import type { PageSummary } from "@hush/contracts";
import { pageReferenceLink } from "@hush/contracts";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ChatDocuments, useChatDocumentItems, useChatDocuments } from "./ChatDocuments";
import { Markdown, MarkdownStream } from "./lib/markdown";
import { MarketingReviewProvider } from "./MarketingReview";

const pages = vi.hoisted(() => ({ all: vi.fn(), list: vi.fn(), get: vi.fn() }));
vi.mock("./lib/rpc", () => ({ rpc: { pages } }));
const PAGE: PageSummary = {
  id: "11111111-1111-4111-8111-111111111111",
  spaceId: "test-space",
  parentId: null,
  title: "Launch draft",
  position: 0,
  revision: 1,
  updatedBy: "bot",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
afterEach(() => vi.restoreAllMocks());

const MISSING = "22222222-2222-4222-8222-222222222222";

function Prose(props: { source: string; stream?: boolean }) {
  const renderInline = useChatDocuments();
  const renderListItem = useChatDocumentItems();
  return props.stream ? (
    <MarkdownStream
      source={props.source}
      live
      renderInline={renderInline}
      renderListItem={renderListItem}
    />
  ) : (
    <Markdown source={props.source} renderInline={renderInline} renderListItem={renderListItem} />
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  pages.all.mockResolvedValue({ pages: [PAGE] });
  pages.list.mockResolvedValue({ pages: [PAGE] });
  pages.get.mockResolvedValue({ page: { ...PAGE, body: "A saved draft for your campaign." } });
});

test("a document title opens the actual saved page, with no external URL or claimed title", async () => {
  const open = vi.fn();
  const { container } = render(() => (
    <ChatDocuments scope="bot" onOpenPage={open}>
      <Prose source={`Saved ${pageReferenceLink({ ...PAGE, title: "Claimed title" })}.`} />
    </ChatDocuments>
  ));
  const document = await screen.findByRole("button", { name: PAGE.title });
  fireEvent.click(document);
  expect(open).toHaveBeenCalledWith(PAGE.spaceId, PAGE.id);
  expect(container.textContent).not.toContain(PAGE.id);
  expect(container.textContent).not.toContain("Claimed title");
  expect(container.querySelector("a")).toBeNull();
  expect(pages.all).toHaveBeenCalledTimes(1);
});

test("older replies replace known page IDs and duplicate quoted titles while preserving code and URLs", async () => {
  const source = [
    `1. \`${PAGE.id}\` – "${PAGE.title}" (under Social).`,
    `2. ${PAGE.id} — “${PAGE.title}” (under Media).`,
    `3. ${MISSING} stays unknown.`,
    "",
    `[${PAGE.id}](https://example.com) https://example.com/${PAGE.id}`,
    `prefix-${PAGE.id} and ${PAGE.id}-suffix ${PAGE.id}:suffix ${PAGE.id}.suffix`,
    `https://example.com/?ids=other,${PAGE.id} ${PAGE.id}@example.com`,
    "",
    "```json",
    `{"pageId":"${PAGE.id}"}`,
    "```",
  ].join("\n");
  const { container } = render(() => (
    <ChatDocuments scope="bot" onOpenPage={() => {}}>
      <Prose source={source} />
    </ChatDocuments>
  ));
  await waitFor(() => expect(screen.getAllByRole("button", { name: PAGE.title })).toHaveLength(2));
  expect(container.querySelector("ol")?.textContent).toBe(
    `Launch draft↗ (under Social).Launch draft↗ (under Media).${MISSING} stays unknown.`,
  );
  expect(container.querySelectorAll(".chat-document-entry")).toHaveLength(2);
  expect(container.querySelectorAll(".chat-document-link-row")).toHaveLength(2);
  expect(
    [...container.querySelectorAll(".chat-document-description")].map((node) => node.textContent),
  ).toEqual([" (under Social).", " (under Media)."]);
  expect(screen.getByRole("link").textContent).toBe(PAGE.id);
  expect(container.textContent).toContain(`https://example.com/${PAGE.id}`);
  expect(container.textContent).toContain(`prefix-${PAGE.id} and ${PAGE.id}-suffix`);
  expect(container.querySelector("pre code")?.textContent).toBe(`{"pageId":"${PAGE.id}"}`);
});

test("a leading document reference becomes a title row with a safely formatted description", async () => {
  const open = vi.fn();
  const hostile = '<img src="https://example.com/image.png" onerror="alert(1)">';
  const { container } = render(() => (
    <ChatDocuments scope="bot" onOpenPage={open}>
      <Prose
        source={`- ${pageReferenceLink({ ...PAGE, title: "Untrusted label" })} — **Ready to review**, with *context* and \`notes\`. [Guide](https://example.com/guide) [Unsafe](javascript:alert(1)) ${hostile}`}
      />
    </ChatDocuments>
  ));
  const title = await screen.findByRole("button", { name: PAGE.title });
  const entry = container.querySelector(".chat-document-entry");
  const description = entry?.querySelector(".chat-document-description");
  expect(entry?.parentElement?.tagName).toBe("LI");
  expect(entry?.querySelector(".chat-document-link-row")).toBe(title);
  expect(description?.contains(title)).toBe(false);
  expect(description?.querySelector("strong")?.textContent).toBe("Ready to review");
  expect(description?.querySelector("em")?.textContent).toBe("context");
  expect(description?.querySelector("code")?.textContent).toBe("notes");
  expect(description?.textContent).toContain(hostile);
  expect(description?.textContent).toContain("Unsafe");
  expect(container.querySelector("img, script, iframe")).toBeNull();
  expect(container.querySelectorAll("a")).toHaveLength(1);
  expect(screen.getByRole("link", { name: "Guide" }).getAttribute("href")).toBe(
    "https://example.com/guide",
  );
  expect(container.textContent).not.toContain(PAGE.id);
  expect(container.textContent).not.toContain("Untrusted label");
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(title);
  expect(open).toHaveBeenCalledExactlyOnceWith(PAGE.spaceId, PAGE.id);
});

test("mid-sentence references stay inline in paragraphs and list items", async () => {
  const { container } = render(() => (
    <ChatDocuments scope="bot" onOpenPage={() => {}}>
      <Prose
        source={`Saved ${pageReferenceLink(PAGE)} for later.\n\n- Read ${pageReferenceLink(PAGE)} before publishing.\n- Compare \`${PAGE.id}\` with the draft.`}
      />
    </ChatDocuments>
  ));
  await waitFor(() => expect(screen.getAllByRole("button", { name: PAGE.title })).toHaveLength(3));
  expect(container.querySelector(".chat-document-entry, .chat-document-link-row")).toBeNull();
  expect(container.querySelector("p")?.textContent).toBe("Saved Launch draft↗ for later.");
  expect([...container.querySelectorAll("li")].map((node) => node.textContent)).toEqual([
    "Read Launch draft↗ before publishing.",
    "Compare Launch draft↗ with the draft.",
  ]);
});

test("unknown references, tasks and fenced or non-reference code never become document entries", async () => {
  const { container } = render(() => (
    <ChatDocuments scope="bot" onOpenPage={() => {}}>
      <Prose
        source={[
          `- ${pageReferenceLink({ ...PAGE, id: MISSING, title: "Unavailable document" })} stays readable.`,
          `- \`${MISSING}\` stays code.`,
          `- \`pageId=${PAGE.id}\` stays code.`,
          `- [ ] ${pageReferenceLink(PAGE)} — unfinished task.`,
          "",
          "```markdown",
          `- ${pageReferenceLink(PAGE)}`,
          "```",
        ].join("\n")}
      />
    </ChatDocuments>
  ));
  await screen.findByRole("button", { name: PAGE.title });
  expect(container.querySelector(".chat-document-entry, .chat-document-link-row")).toBeNull();
  expect(screen.getAllByRole("button", { name: PAGE.title })).toHaveLength(1);
  expect(container.querySelector(".markdown-task button")).toBeTruthy();
  expect(screen.getByRole("checkbox")).toHaveProperty("disabled", true);
  expect(container.textContent).toContain("Unavailable document stays readable.");
  expect([...container.querySelectorAll("li code")].map((node) => node.textContent)).toEqual([
    MISSING,
    `pageId=${PAGE.id}`,
  ]);
  expect(container.querySelector("pre code")?.textContent).toBe(`- ${pageReferenceLink(PAGE)}`);
  expect(screen.queryByRole("link")).toBeNull();
});

test("unknown references are inert and unavailable listings retain readable labels", async () => {
  pages.all.mockRejectedValue(new Error("Unavailable"));
  render(() => (
    <ChatDocuments scope="bot" onOpenPage={() => {}}>
      <Prose source={pageReferenceLink(PAGE)} />
    </ChatDocuments>
  ));
  await waitFor(() => expect(pages.all).toHaveBeenCalledTimes(1));
  expect(screen.getByText(PAGE.title)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
});

test("stable streamed paragraphs resolve asynchronously, rename and disappear after deletion", async () => {
  let finish!: (value: { pages: PageSummary[] }) => void;
  pages.all.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const [changes, setChanges] = createSignal(0);
  const [source, setSource] = createSignal(`Saved ${pageReferenceLink(PAGE)}.\n\nNext`);
  const { container } = render(() => (
    <ChatDocuments scope="bot" changes={changes()} onOpenPage={() => {}}>
      <Prose source={source()} stream />
    </ChatDocuments>
  ));
  const paragraph = container.querySelector("p");
  expect(screen.queryByRole("button")).toBeNull();
  finish({ pages: [PAGE] });
  await screen.findByRole("button", { name: PAGE.title });
  setSource(`Saved ${pageReferenceLink(PAGE)}.\n\nNext paragraph grows`);
  expect(container.querySelector("p")).toBe(paragraph);
  pages.all.mockResolvedValue({ pages: [{ ...PAGE, title: "Renamed draft" }] });
  setChanges(1);
  await screen.findByRole("button", { name: "Renamed draft" });
  expect(container.querySelector("p")).toBe(paragraph);
  pages.all.mockResolvedValue({ pages: [] });
  setChanges(2);
  await waitFor(() => expect(screen.queryByRole("button")).toBeNull());
  expect(container.textContent).toContain(PAGE.title);
});

test("stable streamed document entries resolve, rename and return to prose after deletion", async () => {
  let finish!: (value: { pages: PageSummary[] }) => void;
  pages.all.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const [changes, setChanges] = createSignal(0);
  const list = `1. ${pageReferenceLink(PAGE)} — **Review** the saved draft.`;
  const [source, setSource] = createSignal(`${list}\n\nNext`);
  const { container } = render(() => (
    <ChatDocuments scope="bot" changes={changes()} onOpenPage={() => {}}>
      <Prose source={source()} stream />
    </ChatDocuments>
  ));
  const item = container.querySelector("li");
  expect(item).toBeTruthy();
  expect(container.querySelector(".chat-document-entry")).toBeNull();
  finish({ pages: [PAGE] });
  await screen.findByRole("button", { name: PAGE.title });
  expect(container.querySelectorAll(".chat-document-entry")).toHaveLength(1);
  expect(container.querySelector(".chat-document-description strong")?.textContent).toBe("Review");

  setSource(`${list}\n\nNext paragraph grows`);
  expect(container.querySelector("li")).toBe(item);
  pages.all.mockResolvedValue({ pages: [{ ...PAGE, title: "Renamed draft" }] });
  setChanges(1);
  await screen.findByRole("button", { name: "Renamed draft" });
  expect(container.querySelector("li")).toBe(item);
  expect(container.querySelector(".chat-document-description")?.textContent).toContain(
    "Review the saved draft.",
  );
  expect(container.textContent).not.toContain(PAGE.title);

  pages.all.mockResolvedValue({ pages: [] });
  setChanges(2);
  await waitFor(() => expect(container.querySelector(".chat-document-entry")).toBeNull());
  expect(container.querySelector("li")).toBe(item);
  expect(screen.queryByRole("button")).toBeNull();
  expect(item?.textContent).toBe("Launch draft — Review the saved draft.");
  expect(item?.querySelector("strong")?.textContent).toBe("Review");
  expect(container.textContent).not.toContain(PAGE.id);
});

test("a late read from a previous conversation cannot replace the current index", async () => {
  let finish!: (value: { pages: PageSummary[] }) => void;
  pages.all.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  pages.all.mockResolvedValue({ pages: [] });
  const [scope, setScope] = createSignal("first");
  render(() => (
    <ChatDocuments scope={scope()} onOpenPage={() => {}}>
      <Prose source={pageReferenceLink(PAGE)} />
    </ChatDocuments>
  ));
  setScope("second");
  await waitFor(() => expect(pages.all).toHaveBeenCalledTimes(2));
  finish({ pages: [PAGE] });
  await Promise.resolve();
  expect(screen.queryByRole("button")).toBeNull();
});

test("a product conversation reads only its bound Space summaries", async () => {
  render(() => (
    <ChatDocuments scope="cmo" spaceId={PAGE.spaceId} onOpenPage={() => {}}>
      <Prose source={pageReferenceLink(PAGE)} />
    </ChatDocuments>
  ));
  await screen.findByRole("button", { name: PAGE.title });
  expect(pages.list).toHaveBeenCalledWith({ spaceId: PAGE.spaceId });
  expect(pages.all).not.toHaveBeenCalled();
});

test("fixed product page hashes resolve only when the page exists", async () => {
  const fixed = { ...PAGE, id: "a".repeat(64), title: "Product brief" };
  pages.all.mockResolvedValue({ pages: [fixed] });
  const { container } = render(() => (
    <ChatDocuments scope="bot" onOpenPage={() => {}}>
      <Prose source={`Read ${fixed.id} and ${"b".repeat(64)}.`} />
    </ChatDocuments>
  ));
  await screen.findByRole("button", { name: "Product brief" });
  expect(container.textContent).not.toContain(fixed.id);
  expect(container.textContent).toContain("b".repeat(64));
});

test("a title opens a read-only sidebar and keeps the chat draft and focus intact", async () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 1000,
  } as DOMRect);
  const open = vi.fn();
  const { container } = render(() => (
    <MarketingReviewProvider scope="bot">
      <input aria-label="Message" />
      <ChatDocuments scope="bot" onOpenPage={open}>
        <Prose source={pageReferenceLink(PAGE)} />
      </ChatDocuments>
    </MarketingReviewProvider>
  ));
  const composer = screen.getByRole("textbox", { name: "Message" }) as HTMLInputElement;
  fireEvent.input(composer, { target: { value: "My unsent thought" } });
  const title = await screen.findByRole("button", { name: PAGE.title });
  expect(pages.get).not.toHaveBeenCalled();
  fireEvent.click(title);
  const sidebar = screen.getByRole("complementary", { name: PAGE.title });
  expect(sidebar).toBeTruthy();
  expect(title.getAttribute("aria-expanded")).toBe("true");
  expect(await screen.findByText("A saved draft for your campaign.")).toBeTruthy();
  expect(pages.get).toHaveBeenCalledWith(
    { spaceId: PAGE.spaceId, pageId: PAGE.id },
    { signal: expect.any(AbortSignal) },
  );
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox", { name: "Message" })).toBe(composer);
  expect(composer.value).toBe("My unsent thought");
  expect(sidebar.querySelector("textarea, [contenteditable=true]")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Expand document" }));
  expect(container.querySelector(".marketing-review-layout")?.hasAttribute("data-expanded")).toBe(
    true,
  );
  fireEvent.click(screen.getByRole("button", { name: "Collapse document" }));
  fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
  await waitFor(() => expect(document.activeElement).toBe(title));
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(title.getAttribute("aria-expanded")).toBe("false");
  expect(composer.value).toBe("My unsent thought");
  fireEvent.click(title);
  await screen.findByText("A saved draft for your campaign.");
  fireEvent.click(screen.getByRole("button", { name: "Open in Spaces" }));
  expect(open).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledWith(PAGE.spaceId, PAGE.id);
  expect(screen.queryByRole("complementary")).toBeNull();
});

test("a compact chat previews in a closable sheet without navigating away", async () => {
  const open = vi.fn();
  render(() => (
    <MarketingReviewProvider scope="bot">
      <ChatDocuments scope="bot" onOpenPage={open}>
        <Prose source={pageReferenceLink(PAGE)} />
      </ChatDocuments>
    </MarketingReviewProvider>
  ));
  fireEvent.click(await screen.findByRole("button", { name: PAGE.title }));
  const dialog = screen.getByRole("dialog", { name: PAGE.title });
  expect(dialog.hasAttribute("open")).toBe(true);
  await screen.findByText("A saved draft for your campaign.");
  fireEvent.keyDown(screen.getByRole("button", { name: "Close preview" }), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(open).not.toHaveBeenCalled();
});
