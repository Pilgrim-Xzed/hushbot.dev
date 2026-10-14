import { fireEvent, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import styles from "./cmo-space.css?raw";
import { GROUP_PAGE } from "./lib/cmo-space-view";
import { setTimeZonePreference } from "./lib/time-zone";
import { SpacesView } from "./SpacesView";
import {
  answerCmoRpc,
  CMO_BOT,
  CMO_SPACE,
  cmoRpcMock,
  feedOf,
  HANDOFF,
  ledgerItem,
  NOW,
  PROPOSED,
  STOPPED,
  spaceOf,
} from "./test-cmo-space";
import { flush, renderWithProps } from "./test-solid";

const rpc = vi.hoisted(() => ({}) as ReturnType<typeof cmoRpcMock>);
vi.mock("./lib/rpc", () => ({ rpc }));

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(rpc, cmoRpcMock());
  answerCmoRpc(rpc);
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

/** Spaces on the CMO's Space, its Library open, once its reads landed. */
async function renderLibrary() {
  const view = renderWithProps(SpacesView, {
    changes: 0,
    openSpace: { spaceId: CMO_SPACE.id, view: "library" },
    cmoBots: [CMO_BOT],
  });
  await flush(30);
  return view;
}

/** A group of the Library by its heading. */
const group = (name: string) =>
  within(
    screen.getAllByRole("region").find((region) => {
      const heading = region.querySelector("h2");
      return heading?.textContent?.startsWith(name) && region.classList.contains("cmo-group");
    }) ?? document.body,
  );
const groupNames = () =>
  [...document.querySelectorAll(".cmo-group h2")].map((heading) =>
    (heading.textContent ?? "").replace(/\d+$/, ""),
  );
const cardTitles = () =>
  [...document.querySelectorAll(".cmo-card-open")].map((button) => button.textContent ?? "");
const statusChips = () =>
  within(screen.getByRole("group", { name: "Status" }))
    .getAllByRole("button")
    .map((button) => button.textContent ?? "");

describe("CmoLibrary", () => {
  it("lists every group, each card the real preview of what will go out, never interactive", async () => {
    await renderLibrary();
    expect(groupNames()).toEqual(["Needs you", "Going out", "Drafts", "Shipped", "Archived"]);
    const card = group("Needs you")
      .getByRole("button", { name: PROPOSED.title })
      .closest("article");
    if (!card) throw new Error("Missing card");
    const preview = card.querySelector(".cmo-card-preview");
    expect(preview?.hasAttribute("inert")).toBe(true);
    expect(within(card).getByRole("figure", { name: "X post preview" })).toBeTruthy();
    expect(within(card).getByText("Needs you").classList).toContain("marketing-badge");
    expect(within(card).getByText("To X · About $0.02")).toBeTruthy();
    // A post block on a page is a draft with its own preview.
    const draft = group("Drafts").getByRole("button", { name: "Day 2: the brief template" });
    expect(draft.dataset.item).toBe("draft:page-campaign:0123456789abcdef");
    expect(within(draft.closest("article") as HTMLElement).getByRole("figure")).toBeTruthy();
    expect(group("Drafts").getByText("On Campaign · approved")).toBeTruthy();
    // An article page is its search result and opening; a video plan a plain card.
    const article = group("Drafts")
      .getByRole("button", { name: "How to write a product brief" })
      .closest("article") as HTMLElement;
    expect(within(article).getByRole("figure", { name: "Article preview" })).toBeTruthy();
    const video = group("Drafts")
      .getByRole("button", { name: "Ten-minute brief" })
      .closest("article") as HTMLElement;
    expect(within(video).queryByRole("figure")).toBeNull();
    expect(within(video).getByText("Video plan")).toBeTruthy();
  });

  it("chips a held proposal with marketingNeedLabel, and an unknown code with nothing (X4)", async () => {
    rpc.feed.get.mockResolvedValue(
      feedOf({
        needsYou: [STOPPED, ledgerItem({ id: "newer", title: "Newer", needs: "zz_later" })],
      }),
    );
    await renderLibrary();
    const stopped = group("Needs you")
      .getByRole("button", { name: STOPPED.title })
      .closest("article") as HTMLElement;
    expect(within(stopped).getByText("You stopped it").classList).toContain("marketing-badge");
    const newer = group("Needs you")
      .getByRole("button", { name: "Newer" })
      .closest("article") as HTMLElement;
    expect(newer.querySelectorAll(".marketing-badge")).toHaveLength(1);
  });

  it("tints a chip as the Feed does, and wears no alarm for what the owner took down", async () => {
    const taken = ledgerItem({
      id: "taken-x",
      status: "removed",
      title: "Launch day, hour by hour",
      grantId: "grant-x",
      proposedHash: "c".repeat(64),
      remoteId: "1850000000000000009",
      publishedAt: "2026-10-12T08:00:00.000Z",
      takenDownAt: "2026-10-12T10:00:00.000Z",
    });
    rpc.feed.get.mockResolvedValue(
      feedOf({
        needsYou: [STOPPED, ledgerItem({ id: "check", title: "Check me", needs: "check" })],
        shipped: [taken],
      }),
    );
    await renderLibrary();
    const chip = (title: string, text: string) =>
      within(
        group("Needs you").getByRole("button", { name: title }).closest("article") as HTMLElement,
      ).getByText(text);
    // The same codes the Feed tints amber (cmo-feed.css .feed-post-chip) carry their code here.
    expect(chip("Check me", "Check this").dataset.need).toBe("check");
    expect(chip(STOPPED.title, "You stopped it").dataset.need).toBe("stopped");
    const badge = within(
      group("Shipped").getByRole("button", { name: taken.title }).closest("article") as HTMLElement,
    ).getByText(/^Taken down /);
    expect(badge.dataset.status).toBe("taken_down");
    expect(styles).toMatch(
      /\.cmo-need:is\(\[data-need="sensitive"\], \[data-need="check"\], \[data-need="missed"\]\)/,
    );
  });

  it("dates a shipped post's preview the day it went out, where one still to go says now", async () => {
    await renderLibrary();
    const shipped = group("Shipped")
      .getByRole("button", { name: "Three launch lessons" })
      .closest("article") as HTMLElement;
    expect(shipped.querySelector(".post-meta")?.textContent).toContain("Oct 11");
    const proposed = group("Needs you")
      .getByRole("button", { name: PROPOSED.title })
      .closest("article") as HTMLElement;
    expect(proposed.querySelector(".post-meta")?.textContent).toContain("now");
  });

  it("narrows by status and channel, counts each chip, and Clear filters brings everything back", async () => {
    await renderLibrary();
    expect(statusChips()).toEqual([
      "All",
      "Needs you3",
      "Going out2",
      "Drafts4",
      "Shipped3",
      "Archived2",
    ]);
    fireEvent.click(screen.getByRole("button", { name: /^Going out/ }));
    expect(groupNames()).toEqual(["Going out"]);
    expect(screen.getByRole("button", { name: /^Going out/ }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "All channels" }));
    expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([
      "All channels",
      "X",
      "LinkedIn",
      "Reddit",
      "Articles",
      "Video",
      "Other",
    ]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Articles" }));
    expect(cardTitles()).toEqual(["The launch checklist"]);
    // Counts follow the channel.
    expect(statusChips()).toEqual([
      "All",
      "Needs you0",
      "Going out1",
      "Drafts1",
      "Shipped1",
      "Archived0",
    ]);
    fireEvent.click(screen.getByRole("button", { name: /^Archived/ }));
    expect(screen.getByText("Nothing matches.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(groupNames()).toEqual(["Needs you", "Going out", "Drafts", "Shipped", "Archived"]);
    expect(screen.getByRole("button", { name: "All channels" })).toBeTruthy();
  });

  it("previews four per group and browses the full collection in bounded pages", async () => {
    expect(GROUP_PAGE).toBe(12);
    const many = Array.from({ length: GROUP_PAGE + 2 }, (_, index) =>
      ledgerItem({ id: `many-${index}`, title: `Post ${index}`, createdAt: NOW.toISOString() }),
    );
    rpc.feed.get.mockResolvedValue(feedOf({ needsYou: many }));
    await renderLibrary();
    expect(group("Needs you").getAllByRole("article")).toHaveLength(4);
    fireEvent.click(group("Needs you").getByRole("button", { name: "View all needs you" }));
    expect(group("Needs you").getAllByRole("article")).toHaveLength(GROUP_PAGE);
    expect(
      group("Needs you").getByRole("button", { name: "Previous" }).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(group("Needs you").getByRole("button", { name: "Next" }));
    expect(group("Needs you").getAllByRole("article")).toHaveLength(2);
    expect(group("Needs you").getByRole("status").textContent).toBe("13–14 of 14");
    expect(group("Needs you").getByRole("button", { name: "Next" }).hasAttribute("disabled")).toBe(
      true,
    );
    fireEvent.click(group("Needs you").getByRole("button", { name: "Previous" }));
    expect(group("Needs you").getAllByRole("article")).toHaveLength(GROUP_PAGE);
  });

  it("searches content inside the library and resets its page when the query changes", async () => {
    const many = Array.from({ length: GROUP_PAGE + 2 }, (_, index) =>
      ledgerItem({
        id: `search-${index}`,
        title: `Post ${String(index).padStart(2, "0")}`,
        body: index === 13 ? "A distinctive audience insight" : "A launch draft",
      }),
    );
    rpc.feed.get.mockResolvedValue(feedOf({ needsYou: many }));
    await renderLibrary();
    fireEvent.click(group("Needs you").getByRole("button", { name: "View all needs you" }));
    fireEvent.click(group("Needs you").getByRole("button", { name: "Next" }));
    fireEvent.input(screen.getByRole("searchbox", { name: "Search content" }), {
      target: { value: "distinctive" },
    });
    await flush(5);
    expect(cardTitles()).toEqual(["Post 13"]);
    expect(rpc.pages.search).not.toHaveBeenCalled();
    fireEvent.input(screen.getByRole("searchbox", { name: "Search content" }), {
      target: { value: "" },
    });
    await flush(5);
    expect(group("Needs you").getByRole("status").textContent).toBe("1–12 of 14");
  });

  it("keeps Archived folded behind its toggle until it is opened or chosen", async () => {
    await renderLibrary();
    const toggle = document.querySelector<HTMLButtonElement>(".cmo-group-toggle");
    if (!toggle) throw new Error("Missing toggle");
    expect(toggle.textContent).toBe("Archived2");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const list = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(list?.hidden).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(list?.hidden).toBe(false);
    expect(group("Archived").getByText("Expired")).toBeTruthy();
    // Chosen as the status, it is open.
    fireEvent.click(toggle);
    fireEvent.click(
      within(screen.getByRole("group", { name: "Status" })).getByRole("button", {
        name: /^Archived/,
      }),
    );
    expect(document.querySelector(".cmo-group-toggle")).toBeNull();
    expect(group("Archived").getByText("Skipped")).toBeTruthy();
  });

  it("lists the same entries as a table in the list layout", async () => {
    localStorage.setItem("hush-pages-layout", "list");
    await renderLibrary();
    const table = within(group("Needs you").getByRole("table"));
    expect(table.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Name",
      "Channel",
      "Status",
      "When",
    ]);
    const row = table.getByRole("button", { name: HANDOFF.title }).closest("tr") as HTMLElement;
    expect(row.querySelector(".spaces-open-title")?.textContent).toBe(HANDOFF.title);
    expect([...row.querySelectorAll("td")].slice(1).map((cell) => cell.textContent)).toEqual([
      "Reddit",
      "You post it",
      "8:50 AM",
    ]);
  });

  it("hides Drafts and Archived, chips and all, when the Space read is missing", async () => {
    rpc.marketingSpace.get.mockRejectedValue(new Error("older API"));
    await renderLibrary();
    expect(groupNames()).toEqual(["Needs you", "Going out", "Shipped"]);
    expect(statusChips()).toEqual(["All", "Needs you3", "Going out2", "Shipped3"]);
  });

  it("says when there is nothing yet, and offers Try again when the ledger read failed", async () => {
    rpc.feed.get.mockResolvedValue(
      feedOf({ needsYou: [], goingOut: [], shipped: [], waiting: [] }),
    );
    rpc.marketingSpace.get.mockResolvedValue(spaceOf({ drafts: [], articles: [], archived: [] }));
    const view = await renderLibrary();
    expect(screen.getByText("Drafts and posts show up here.")).toBeTruthy();
    view.unmount();

    rpc.feed.get.mockRejectedValueOnce(new Error("offline"));
    await renderLibrary();
    expect(screen.getByText("Couldn’t load the library.")).toBeTruthy();
    rpc.feed.get.mockResolvedValue(feedOf());
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush(20);
    expect(groupNames()[0]).toBe("Needs you");
  });

  it("says it is loading until the ledger and the Space read landed", async () => {
    let land: (value: unknown) => void = () => {};
    rpc.marketingSpace.get.mockReturnValue(new Promise((resolve) => (land = resolve)));
    await renderLibrary();
    expect(screen.getByText("Loading the library…")).toBeTruthy();
    expect(groupNames()).toEqual([]);
    land(spaceOf());
    await flush(10);
    expect(groupNames()).toContain("Drafts");
  });

  it("styles with tokens only", () => {
    expect(styles).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});
