import type { MarketingBlock, MarketingFix, MarketingItem } from "@hush/contracts";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FixResult } from "./FixResult";
import { createItemActions } from "./lib/item-actions";
import { setTimeZonePreference } from "./lib/time-zone";
import { MarketingCard } from "./MarketingCard";
import { MarketingReviewProvider } from "./MarketingReview";
import { SpacesView } from "./SpacesView";
import {
  answerCmoRpc,
  at,
  CMO_BOT,
  CMO_SPACE,
  cmoRpcMock,
  DESTINATIONS,
  feedOf,
  ledgerItem,
  NOW,
} from "./test-cmo-space";
import { flush } from "./test-solid";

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

const PRICING = "https://example.com/pricing";
const GUIDE = "https://example.com/guides/launch";
const FAQ = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: [
    { "@type": "Question", name: "What does a launch brief hold?" },
    { "@type": "Question", name: "Who approves the drafts?" },
  ],
});

/** The card's fixes: Example Co's pricing page, then its launch guide (a trailing slash aside). */
const FIXES: MarketingFix[] = [
  {
    id: "pricing-title",
    url: PRICING,
    kind: "title",
    before: "Pricing",
    after: "Example Co pricing: plans for small product teams",
    why: "The title names the product and the audience.",
    path: "cms",
  },
  {
    id: "pricing-meta",
    url: PRICING,
    kind: "meta",
    before: "Our plans.",
    after: "Compare Example Co plans. Start free, upgrade when the team grows.",
    why: "A longer description with the promise.",
    path: "manual",
  },
  {
    id: "guide-title",
    url: `${GUIDE}/`,
    kind: "title",
    before: "Launch guide",
    after: "The launch guide for small product teams | Example Co",
    why: "Says who the guide is for.",
    path: "pr",
  },
  {
    id: "guide-faq",
    url: GUIDE,
    kind: "schema",
    before: "None",
    after: FAQ,
    why: "The guide answers these questions already.",
    path: "manual",
  },
];

const BRAND = { product: "Example Co", siteUrl: "https://example.com/" };

/** The ledger row an applied fixes card leaves for a fix, waiting for the owner. */
function rowOf(fix: MarketingFix, overrides: Partial<MarketingItem> = {}): MarketingItem {
  const body = `${fix.kind} on ${fix.url}: ${fix.before} → ${fix.after}`;
  return ledgerItem({
    id: fix.id,
    kind: "fix",
    channel: "site",
    status: "waiting",
    path: "handoff",
    destinationId: undefined,
    blockId: "fixes-card",
    title: `${fix.kind} on ${fix.url}`,
    body,
    url: fix.url,
    fix: { kind: fix.kind, before: fix.before, after: fix.after, why: fix.why },
    ...overrides,
  });
}

/** One page of ledger fixes in FixResult, with the Feed's actions. */
function renderFixes(url: string, rows: MarketingItem[], botId = CMO_BOT.id) {
  const actions = createItemActions({
    botId: () => botId,
    place: vi.fn(),
    drop: vi.fn(),
    reload: vi.fn(),
  });
  const view = render(() => (
    <FixResult
      page={{ key: url, url, fixes: rows }}
      botId={botId}
      brand={BRAND}
      destinations={DESTINATIONS}
      now={NOW}
      timeZone="UTC"
      actions={actions}
    />
  ));
  return { view, scope: within(view.container as HTMLElement) };
}

const field = (scope: ReturnType<typeof within>, selector: string) =>
  scope.getByRole("figure").querySelector(selector)?.textContent;
/** A figure's markup without the ids each render makes up. */
const markup = (element: Element) =>
  element.outerHTML.replace(/ (id|aria-labelledby)="[^"]*"/g, "");

describe("FixResult", () => {
  it("shows the page as a results page lists it, Now and After, Desktop and Mobile", () => {
    const { scope } = renderFixes(PRICING, [rowOf(FIXES[0]!), rowOf(FIXES[1]!)]);
    expect(scope.getByRole("figure", { name: "Search result preview, after fixes" })).toBeTruthy();
    expect(field(scope, ".serp-title")).toBe(FIXES[0]!.after);
    expect(field(scope, ".serp-snippet")).toBe(FIXES[1]!.after);
    expect(field(scope, ".serp-site")).toBe("Example Co");
    expect(scope.getByRole("figure").querySelector("img")?.getAttribute("src")).toBe(
      `/site-icon/${CMO_BOT.id}/example.com`,
    );
    expect(
      scope.getByRole("meter", { name: `Title: ${FIXES[0]!.after.length} of 60 characters` }),
    ).toBeTruthy();

    fireEvent.click(scope.getByRole("button", { name: "Now" }));
    expect(scope.getByRole("figure", { name: "Search result preview, now" })).toBeTruthy();
    expect(field(scope, ".serp-title")).toBe("Pricing");
    expect(field(scope, ".serp-snippet")).toBe("Our plans.");
    expect(scope.getByRole("meter", { name: "Title: 7 of 60 characters" })).toBeTruthy();

    expect(scope.getByRole("figure").dataset.mode).toBe("desktop");
    fireEvent.click(scope.getByRole("button", { name: "Mobile" }));
    expect(scope.getByRole("figure").dataset.mode).toBe("mobile");

    // Each fix: what it changes, why, its text before and after, and the Feed's actions.
    const rows = scope.getAllByRole("listitem").filter((row) => row.matches(".cmo-fix"));
    expect(rows.map((row) => row.querySelector(".marketing-fix-kind")?.textContent)).toEqual([
      "Title",
      "Meta description",
    ]);
    const first = within(rows[0]!);
    expect(first.getByText(FIXES[0]!.why)).toBeTruthy();
    expect(first.getByText("Before · 7 characters")).toBeTruthy();
    expect(first.getByText(FIXES[0]!.after).tagName).toBe("INS");
    expect(
      first
        .getAllByRole("button")
        .filter((button) => button.matches(".btn, .text-btn"))
        .map((button) => button.textContent),
    ).toEqual(["Copy", "I posted it", "Not now"]);
  });

  it("shows After alone once nothing waits: a done fix's receipt, one set aside said so", () => {
    const { scope } = renderFixes(PRICING, [
      rowOf(FIXES[0]!, {
        status: "published",
        url: PRICING,
        publishedAt: at(-120),
        approvedAt: at(-125),
      }),
      rowOf(FIXES[1]!, { status: "skipped", updatedAt: at(-60) }),
    ]);
    expect(scope.queryByRole("group", { name: "Search preview version" })).toBeNull();
    expect(scope.getByRole("figure", { name: "Search result preview, after fixes" })).toBeTruthy();
    // The skipped description is no part of After.
    expect(field(scope, ".serp-title")).toBe(FIXES[0]!.after);
    expect(field(scope, ".serp-snippet")).toBe("Our plans.");
    const receipt = document.querySelector(".cmo-fix .cmo-feed-receipts > li.cmo-feed-receipt");
    expect(within(receipt as HTMLElement).getByText("Published")).toBeTruthy();
    const skipped = document.querySelector('.cmo-fix[data-status="skipped"]') as HTMLElement;
    expect(within(skipped).getByText("Skipped")).toBeTruthy();
    expect(within(skipped).queryByRole("button")).toBeNull();
  });

  it("turns back to After once the last waiting fix is done, whatever side was shown", () => {
    const actions = createItemActions({
      botId: () => CMO_BOT.id,
      place: vi.fn(),
      drop: vi.fn(),
      reload: vi.fn(),
    });
    const waiting = [rowOf(FIXES[0]!), rowOf(FIXES[1]!)];
    const [rows, setRows] = createSignal<MarketingItem[]>(waiting);
    const view = render(() => (
      <FixResult
        page={{ key: PRICING, url: PRICING, fixes: rows() }}
        botId={CMO_BOT.id}
        brand={BRAND}
        destinations={DESTINATIONS}
        now={NOW}
        timeZone="UTC"
        actions={actions}
      />
    ));
    const scope = within(view.container as HTMLElement);
    fireEvent.click(scope.getByRole("button", { name: "Now" }));
    expect(field(scope, ".serp-title")).toBe("Pricing");
    // Both are posted: nothing waits, so the page shows as it now is, with no switch.
    setRows(
      waiting.map((row) => ({
        ...row,
        status: "published",
        publishedAt: at(-5),
        approvedAt: at(-6),
      })),
    );
    expect(scope.queryByRole("button", { name: "Now" })).toBeNull();
    expect(scope.getByRole("figure", { name: "Search result preview, after fixes" })).toBeTruthy();
    expect(field(scope, ".serp-title")).toBe(FIXES[0]!.after);
  });

  it("reads an older row's text back, and shows text it can't read as it is", () => {
    const { fix: _fix, ...older } = rowOf(FIXES[0]!);
    const unreadable = { ...older, id: "odd", body: "A note about the pricing page." };
    const { scope } = renderFixes(PRICING, [older, unreadable]);
    expect(field(scope, ".serp-title")).toBe(FIXES[0]!.after);
    const rows = [...document.querySelectorAll<HTMLElement>(".cmo-fix")];
    expect(within(rows[0]!).getByText(FIXES[0]!.after).tagName).toBe("INS");
    // No reason without the structured fix; the unreadable row's text in full.
    expect(within(rows[0]!).queryByText(FIXES[0]!.why)).toBeNull();
    expect(within(rows[1]!).getByText("A note about the pricing page.")).toBeTruthy();
    expect(rows[1]!.querySelector(".marketing-diff")).toBeNull();
  });

  it("shows each page as the fixes card shows it (parity with MarketingCard)", () => {
    const block: MarketingBlock = {
      kind: "marketing",
      id: "fixes-card",
      version: 1,
      card: { type: "fixes", objective: "Read well in search", fixes: FIXES },
    };
    const card = render(() => (
      <MarketingReviewProvider scope={CMO_BOT.id} botName="CMO" identity={BRAND}>
        <MarketingCard block={structuredClone(block)} state="open" onRespond={async () => true} />
      </MarketingReviewProvider>
    ));
    fireEvent.click(screen.getByRole("button", { name: /^Site fixes v1/ }));
    const pane = within(screen.getByRole("dialog", { name: "Site fixes" }));
    const fromCard = (label: string) =>
      within(pane.getByRole("region", { name: label })).getByRole("figure");
    const sides = (figure: () => HTMLElement) => {
      const after = markup(figure());
      fireEvent.click(within(figure()).getByRole("button", { name: "Now" }));
      const now = markup(figure());
      fireEvent.click(within(figure()).getByRole("button", { name: "After" }));
      return { after, now };
    };
    const expected = {
      pricing: sides(() => fromCard("example.com/pricing")),
      guide: sides(() => fromCard("example.com/guides/launch")),
    };
    card.unmount();

    for (const [name, url, fixes] of [
      ["pricing", PRICING, FIXES.slice(0, 2)],
      ["guide", GUIDE, FIXES.slice(2)],
    ] as const) {
      const { view, scope } = renderFixes(
        url,
        fixes.map((fix) => rowOf(fix)),
        CMO_BOT.id,
      );
      expect(sides(() => scope.getByRole("figure"))).toEqual(expected[name]);
      view.unmount();
    }
    expect(expected.guide.after).toContain("What does a launch brief hold?");
  });
});

describe("Spaces › Library: a page's fixes", () => {
  it("lists a page once with its fixes as its result, and opens them in the pane", async () => {
    const rows = [rowOf(FIXES[0]!), rowOf(FIXES[1]!), rowOf(FIXES[2]!, { createdAt: at(-10) })];
    rpc.feed.get.mockImplementation(async () =>
      feedOf({ needsYou: rows, waiting: rows, goingOut: [], shipped: [] }),
    );
    rpc.items.dismiss.mockResolvedValue({ ok: true });
    render(() => (
      <SpacesView
        changes={0}
        openSpace={{ spaceId: CMO_SPACE.id, view: "library" }}
        cmoBots={[CMO_BOT]}
      />
    ));
    await flush(30);
    const cards = [...document.querySelectorAll<HTMLElement>("article.cmo-card")].filter(
      (card) => card.querySelector(".cmo-card-channel")?.textContent === "Site fixes",
    );
    expect(cards.map((card) => card.querySelector(".cmo-card-open")?.textContent)).toEqual([
      "example.com/guides/launch",
      "example.com/pricing",
    ]);
    const pricing = within(cards[1]!);
    expect(pricing.getByText("2 fixes · You post it")).toBeTruthy();
    expect(pricing.getByText("You post it", { selector: ".marketing-badge" })).toBeTruthy();
    const thumbnail = cards[1]!.querySelector(".cmo-card-preview[inert] figure.serp");
    expect(thumbnail?.querySelector(".serp-title")?.textContent).toBe(FIXES[0]!.after);
    expect(thumbnail?.querySelector(".serp-switch")).toBeNull();

    fireEvent.click(pricing.getByRole("button", { name: "example.com/pricing" }));
    await flush(5);
    const pane = within(document.querySelector(".cmo-pane") as HTMLElement);
    expect(pane.getByRole("heading", { level: 2, name: "example.com/pricing" })).toBeTruthy();
    expect(pane.getByText("Needs you · Site fixes")).toBeTruthy();
    expect(pane.getByRole("figure", { name: "Search result preview, after fixes" })).toBeTruthy();
    expect(pane.getByRole("button", { name: "Now" })).toBeTruthy();

    // Not now on one fix: the page stays open with the other.
    const meta = pane.getByRole("listitem", { name: rows[1]!.title });
    fireEvent.click(within(meta).getByRole("button", { name: "Not now" }));
    await flush(10);
    expect(rpc.items.dismiss).toHaveBeenCalledExactlyOnceWith({
      botId: CMO_BOT.id,
      id: FIXES[1]!.id,
      version: 1,
    });
    expect(document.querySelectorAll(".cmo-pane .cmo-fix")).toHaveLength(1);
  });
});
