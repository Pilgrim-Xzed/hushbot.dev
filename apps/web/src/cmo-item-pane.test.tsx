import type { MarketingFeed, MarketingItem } from "@hush/contracts";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CmoFeed } from "./CmoFeed";
import { setTimeZonePreference } from "./lib/time-zone";
import { SpacesView } from "./SpacesView";
import { AUTOPILOT_ON } from "./test-autopilot";
import {
  AUTOPILOT,
  answerCmoRpc,
  at,
  CMO_BOT,
  CMO_SPACE,
  cmoRpcMock,
  DRAFT_X,
  feedOf,
  ledgerItem,
  NOW,
  PROPOSED,
  SHIPPED_X,
} from "./test-cmo-space";
import { flush } from "./test-solid";

const rpc = vi.hoisted(() => ({}) as ReturnType<typeof cmoRpcMock>);
vi.mock("./lib/rpc", () => ({ rpc }));

/** What the server holds: actions change it, and every read returns it. */
let server: MarketingFeed;

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(rpc, cmoRpcMock());
  answerCmoRpc(rpc);
  server = feedOf();
  rpc.feed.get.mockImplementation(async () => structuredClone(server));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  setTimeZonePreference("UTC");
  localStorage.clear();
  localStorage.setItem("hush-pages-layout", "grid");
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
});

afterEach(() => {
  setTimeZonePreference(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** Spaces on the CMO's Library, and, with `feed`, the CMO's Feed beside it. */
async function renderSpace(options: { feed?: boolean } = {}) {
  const view = render(() => (
    <>
      {/* As WorkspaceStage mounts it for a CMO, whose Space opens its pages. */}
      {options.feed ? <CmoFeed bot={CMO_BOT} onOpenPage={() => {}} /> : null}
      <SpacesView
        changes={0}
        openSpace={{ spaceId: CMO_SPACE.id, view: "library" }}
        cmoBots={[CMO_BOT]}
      />
    </>
  ));
  await flush(30);
  return view;
}

async function openItem(key: string) {
  const card = document.querySelector<HTMLButtonElement>(`.cmo-card-open[data-item="${key}"]`);
  if (!card) throw new Error(`Missing card ${key}`);
  fireEvent.click(card);
  await flush(5);
  return card;
}

const pane = () => {
  const element = document.querySelector<HTMLElement>(".cmo-pane");
  if (!element) throw new Error("No item pane");
  return element;
};
const inPane = () => within(pane());
const feedView = () => {
  const element = document.querySelector<HTMLElement>(".cmo-feed");
  if (!element) throw new Error("No feed");
  return element;
};
const library = () => {
  const element = document.querySelector<HTMLElement>(".spaces-library");
  if (!element) throw new Error("No library");
  return element;
};
/** A Library group's card titles. */
const groupTitles = (name: string) => {
  const section = [...library().querySelectorAll<HTMLElement>(".cmo-group")].find((group) =>
    group.querySelector("h2")?.textContent?.startsWith(name),
  );
  return [...(section?.querySelectorAll(".cmo-card-open") ?? [])].map(
    (button) => button.textContent,
  );
};

/** A row's markup without the ids each render makes up, to compare two renders of one row. */
function markup(element: Element): string {
  return element.outerHTML.replace(
    / (id|for|aria-labelledby|aria-describedby|aria-controls)="[^"]*"/g,
    "",
  );
}

/** The compact Feed and the pane share the exact preview, actions, timing and notices. */
function expectSameReview(paneRow: Element, feedRow: Element) {
  for (const selector of [
    ".post-preview",
    ".feed-post-text",
    ".feed-post-actions",
    ".feed-post-notice",
  ]) {
    expect([...paneRow.querySelectorAll(selector)].map(markup)).toEqual(
      [...feedRow.querySelectorAll(selector)].map(markup),
    );
  }
}

function reviewGoingOut(title: string) {
  fireEvent.click(within(feedView()).getByRole("button", { name: "Going out" }));
  fireEvent.click(within(feedView()).getByRole("button", { name: `Review ${title}` }));
}

describe("CmoItemPane", () => {
  it("X1: an autopilot post in Going out reads and acts in the pane exactly as in the Feed", async () => {
    rpc.items.stop.mockImplementation(async ({ id }: { id: string }) => {
      const queued = server.goingOut?.find((item) => item.id === id) as MarketingItem;
      const stopped: MarketingItem = {
        ...queued,
        status: "proposed",
        needs: "stopped",
        stoppedAt: NOW.toISOString(),
        version: queued.version + 1,
      };
      server = {
        ...server,
        goingOut: server.goingOut?.filter((item) => item.id !== id),
        needsYou: [stopped, ...(server.needsYou ?? [])],
      };
      return { item: stopped };
    });
    await renderSpace({ feed: true });
    await openItem("item:autopilot-x");
    reviewGoingOut(AUTOPILOT.title);

    // The same row: its preview, its time and its actions, in the Feed's own markup.
    const fromFeed = feedView().querySelector(`li.feed-post[aria-label="${AUTOPILOT.title}"]`);
    const fromPane = pane().querySelector(`li.feed-post[aria-label="${AUTOPILOT.title}"]`);
    if (!fromFeed || !fromPane) throw new Error("Missing row");
    expectSameReview(fromPane, fromFeed);
    const row = within(fromPane as HTMLElement);
    expect(row.getByRole("figure", { name: "X post preview" })).toBeTruthy();
    expect(row.getByText("Goes out 2:30 PM · in 1 h 40 m")).toBeTruthy();
    expect(
      row
        .getAllByRole("button")
        .filter((button) => button.classList.contains("btn"))
        .map((button) => button.textContent),
    ).toEqual(["Stop", "Edit", "Post now"]);
    expect(inPane().getByText("Going out · X")).toBeTruthy();
    expect(inPane().getByText("Under your autopilot")).toBeTruthy();

    // Stop goes through the shared actions: the row is back in Needs you, held as stopped.
    fireEvent.click(row.getByRole("button", { name: "Stop" }));
    await flush(10);
    expect(rpc.items.stop).toHaveBeenCalledExactlyOnceWith({
      botId: CMO_BOT.id,
      id: AUTOPILOT.id,
      version: AUTOPILOT.version,
    });
    expect(inPane().getByText("Needs you · X")).toBeTruthy();
    expect(inPane().getByText("You stopped it")).toBeTruthy();
    expect(inPane().queryByText("Under your autopilot")).toBeNull();
    expect(screen.getAllByText("Stopped. It’s in Needs you.").length).toBeGreaterThan(0);
    expect(groupTitles("Needs you")).toContain(AUTOPILOT.title);
    expect(groupTitles("Going out")).not.toContain(AUTOPILOT.title);
    const card = library()
      .querySelector(`.cmo-card-open[data-item="item:${AUTOPILOT.id}"]`)
      ?.closest("article") as HTMLElement;
    expect(within(card).getByText("You stopped it")).toBeTruthy();

    // The Feed reads the same ledger: back at the window, it shows the same.
    window.dispatchEvent(new Event("focus"));
    await flush(20);
    fireEvent.click(within(feedView()).getByRole("button", { name: "Needs you" }));
    const needs = within(
      within(feedView()).getByRole("region", { name: "Needs you" }) as HTMLElement,
    );
    const stopped = needs.getByRole("listitem", { name: AUTOPILOT.title });
    expect(within(stopped).getByText("You stopped it")).toBeTruthy();
    expect(
      within(feedView()).queryByRole("region", { name: "Going out" })?.textContent ?? "",
    ).not.toContain(AUTOPILOT.title);
  });

  it("acts on a proposal with the Feed's actions: Post approves it", async () => {
    rpc.items.approve.mockImplementation(async () => ({
      item: { ...PROPOSED, status: "authorized", approvedAt: NOW.toISOString(), version: 2 },
    }));
    await renderSpace();
    await openItem(`item:${PROPOSED.id}`);
    expect(inPane().getByText("Needs you · X")).toBeTruthy();
    fireEvent.click(inPane().getByRole("button", { name: "Post" }));
    await flush(10);
    expect(rpc.items.approve).toHaveBeenCalledExactlyOnceWith({
      botId: CMO_BOT.id,
      id: PROPOSED.id,
      version: PROPOSED.version,
    });
    expect(inPane().getByText("Going out · X")).toBeTruthy();
    expect(inPane().getByText("You approved 12:50 PM")).toBeTruthy();
    expect(groupTitles("Going out")).toContain(PROPOSED.title);
  });

  it("shows a shipped post's preview, then its receipt", async () => {
    await renderSpace();
    await openItem(`item:${SHIPPED_X.id}`);
    expect(inPane().getByRole("heading", { level: 2, name: SHIPPED_X.title })).toBeTruthy();
    expect(inPane().getByText("Shipped · X")).toBeTruthy();
    expect(inPane().getByText("Under your autopilot")).toBeTruthy();
    const figure = inPane().getByRole("figure", { name: "X post preview" });
    expect(figure.querySelector(".post-meta")?.textContent).toContain("Oct 11");
    const receipt = pane().querySelector(".cmo-feed-receipts > li.cmo-feed-receipt");
    expect(receipt?.getAttribute("aria-label")).toBe(SHIPPED_X.title);
    expect(within(receipt as HTMLElement).getByText("Posted")).toBeTruthy();
  });

  it("opens a draft's page in Preview, closing the pane", async () => {
    await renderSpace();
    await openItem(`draft:${DRAFT_X.id}`);
    expect(inPane().getByText("Drafts · X")).toBeTruthy();
    expect(inPane().getByText("On Campaign · approved")).toBeTruthy();
    expect(inPane().getByRole("figure", { name: "X post preview" })).toBeTruthy();
    fireEvent.click(inPane().getByRole("button", { name: "Open page" }));
    await flush(10);
    expect(document.querySelector(".cmo-pane")).toBeNull();
    expect(rpc.pages.get).toHaveBeenCalledWith({ spaceId: CMO_SPACE.id, pageId: "page-campaign" });
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Page title" }).value).toBe(
      "Campaign",
    );
    expect(screen.getByRole("button", { name: "Preview" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("says when the entry is no longer here", async () => {
    rpc.items.dismiss.mockResolvedValue({ ok: true });
    await renderSpace();
    await openItem(`item:${PROPOSED.id}`);
    fireEvent.click(inPane().getByRole("button", { name: "Not now" }));
    await flush(10);
    const gone = inPane().getByText("No longer here.").parentElement as HTMLElement;
    fireEvent.click(within(gone).getByRole("button", { name: "Back to library" }));
    await flush(5);
    expect(document.querySelector(".cmo-pane")).toBeNull();
  });

  it("reads its place in the breadcrumb, expands, and Escape returns focus to the card", async () => {
    await renderSpace();
    const card = await openItem(`item:${PROPOSED.id}`);
    const crumbs = within(inPane().getByRole("navigation", { name: "Breadcrumb" }));
    expect(crumbs.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "All",
      CMO_SPACE.name,
      "Library",
      PROPOSED.title,
    ]);
    expect(document.activeElement).toBe(inPane().getByRole("button", { name: "Back to library" }));
    const layout = document.querySelector(".spaces-layout");
    expect(layout?.hasAttribute("data-open")).toBe(true);
    expect(card.getAttribute("aria-current")).toBe("true");
    fireEvent.click(inPane().getByRole("button", { name: "Expand document" }));
    expect(layout?.hasAttribute("data-expanded")).toBe(true);
    fireEvent.keyDown(pane(), { key: "Escape" });
    await flush(5);
    expect(document.querySelector(".cmo-pane")).toBeNull();
    expect(layout?.hasAttribute("data-open")).toBe(false);
    expect(layout?.hasAttribute("data-expanded")).toBe(false);
    expect(document.activeElement).toBe(
      document.querySelector(`.cmo-card-open[data-item="item:${PROPOSED.id}"]`),
    );
  });

  it("leaves an open page for an item, and a page for the item, one at a time", async () => {
    await renderSpace();
    await openItem(`item:${PROPOSED.id}`);
    fireEvent.click(screen.getByRole("button", { name: "Pages" }));
    await flush(10);
    // The Pages view reads no ledger, and the pane went with the Library.
    expect(document.querySelector(".cmo-pane")).toBeNull();
    expect(screen.getByRole("button", { name: "Pages" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("X1: an autopilot article draws the same row in both, its AI line included", async () => {
    const article = ledgerItem({
      id: "autopilot-article",
      kind: "article",
      channel: "cms",
      status: "scheduled",
      destinationId: "conn-wp:site",
      title: "How to plan a launch on one page",
      body: "# How to plan a launch on one page\n\nStart with the audience and one promise.",
      grantId: "grant-articles",
      proposedHash: "f".repeat(64),
      pageId: "page-article",
      revision: 2,
      scheduledFor: at(300),
      createdAt: at(-10),
      updatedAt: at(-10),
    });
    server = feedOf({ goingOut: [AUTOPILOT, article] });
    rpc.autopilot.get.mockResolvedValue({
      ...structuredClone(AUTOPILOT_ON),
      settings: { ...AUTOPILOT_ON.settings, discloseAi: true },
    });
    await renderSpace({ feed: true });
    await openItem(`item:${article.id}`);
    reviewGoingOut(article.title);
    const fromFeed = feedView().querySelector(`li.feed-post[aria-label="${article.title}"]`);
    const fromPane = pane().querySelector(`li.feed-post[aria-label="${article.title}"]`);
    if (!fromFeed || !fromPane) throw new Error("Missing row");
    expectSameReview(fromPane, fromFeed);
    const row = within(fromPane as HTMLElement);
    expect(row.getByText("Ends with “Drafted with AI.”")).toBeTruthy();
    expect(
      row
        .getAllByRole("button")
        .filter((button) => button.classList.contains("btn"))
        .map((button) => button.textContent),
    ).toEqual(["Stop", "Edit page", "Publish now"]);
  });

  it("keyboard: Stop in the pane leaves focus on the row, which stays open", async () => {
    rpc.items.stop.mockImplementation(async () => ({
      item: {
        ...AUTOPILOT,
        status: "proposed",
        needs: "stopped",
        scheduledFor: undefined,
        version: 2,
      },
    }));
    await renderSpace();
    await openItem(`item:${AUTOPILOT.id}`);
    const stop = inPane().getByRole("button", { name: "Stop" });
    stop.focus();
    fireEvent.click(stop);
    await flush(10);
    expect(inPane().getByText("Needs you · X")).toBeTruthy();
    expect(document.activeElement).toBe(inPane().getByRole("listitem", { name: AUTOPILOT.title }));
  });

  it("Escape in Take down's dialog or in an open editor never closes the pane", async () => {
    server = feedOf({ needsYou: [PROPOSED], shipped: [SHIPPED_X] });
    await renderSpace();
    await openItem(`item:${SHIPPED_X.id}`);
    fireEvent.click(inPane().getByRole("button", { name: "Take down" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this post from X?" });
    fireEvent.keyDown(within(dialog).getByRole("button", { name: "Cancel" }), { key: "Escape" });
    await flush(5);
    expect(document.querySelector(".cmo-pane")).not.toBeNull();

    fireEvent.click(inPane().getByRole("button", { name: "Back to library" }));
    await flush(5);
    await openItem(`item:${PROPOSED.id}`);
    fireEvent.click(inPane().getByRole("button", { name: "Edit" }));
    const editor = inPane().getByRole<HTMLTextAreaElement>("textbox", { name: "Edit post" });
    fireEvent.input(editor, { target: { value: "Most plans die in a doc." } });
    fireEvent.keyDown(editor, { key: "Escape" });
    await flush(5);
    expect(document.querySelector(".cmo-pane")).not.toBeNull();
    expect(inPane().getByRole<HTMLTextAreaElement>("textbox", { name: "Edit post" }).value).toBe(
      "Most plans die in a doc.",
    );
    // Anywhere else in the pane, Escape still goes back to the Library.
    fireEvent.keyDown(pane(), { key: "Escape" });
    await flush(5);
    expect(document.querySelector(".cmo-pane")).toBeNull();
  });
});
