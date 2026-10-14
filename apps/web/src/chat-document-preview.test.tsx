import type { Page, PageSummary } from "@hush/contracts";
import { fireEvent, screen } from "@solidjs/testing-library";
import { beforeEach, expect, test, vi } from "vitest";
import { ChatDocumentPreview } from "./ChatDocumentPreview";
import { flush, renderWithProps } from "./test-solid";

const pages = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn(), create: vi.fn() }));
vi.mock("./lib/rpc", () => ({ rpc: { pages } }));

const PAGE: PageSummary = {
  id: "sample-page",
  spaceId: "sample-space",
  parentId: null,
  title: "Campaign",
  position: 0,
  revision: 1,
  updatedBy: "bot",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function saved(body: string, fields: Partial<Page> = {}): { page: Page } {
  return { page: { ...PAGE, body, ...fields } };
}

function pending() {
  let resolve!: (value: { page: Page }) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<{ page: Page }>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => vi.resetAllMocks());

test("loads a safe read-only document and navigates only through the explicit action", async () => {
  const request = pending();
  pages.get.mockReturnValue(request.promise);
  const onOpenPage = vi.fn();
  const view = renderWithProps(ChatDocumentPreview, { page: PAGE, onOpenPage });
  expect(screen.getByRole("status").textContent).toBe("Loading document…");
  expect(pages.get).toHaveBeenCalledWith(
    { spaceId: PAGE.spaceId, pageId: PAGE.id },
    { signal: expect.any(AbortSignal) },
  );
  expect(onOpenPage).not.toHaveBeenCalled();

  const hostile = '<script>alert(1)</script><img src="https://example.com/image.png">';
  request.resolve(
    saved(`# Overview\n\n**Saved copy**\n\n- [ ] Review later\n\n${hostile}`, {
      title: "Current campaign",
      revision: 3,
      updatedBy: "owner",
    }),
  );
  await flush(3);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("heading", { name: "Current campaign" })).toBeTruthy();
  expect(screen.getByText("v3 · Updated by you")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Overview" })).toBeTruthy();
  expect(screen.getByText("Saved copy").tagName).toBe("STRONG");
  expect(screen.getByRole("checkbox", { name: "Review later" })).toHaveProperty("disabled", true);
  expect(view.container.textContent).toContain(hostile);
  expect(view.container.querySelector("script, img, textarea, [contenteditable=true]")).toBeNull();
  expect(pages.update).not.toHaveBeenCalled();
  expect(pages.create).not.toHaveBeenCalled();
  expect(onOpenPage).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Open in Spaces" }));
  expect(onOpenPage).toHaveBeenCalledExactlyOnceWith(PAGE.spaceId, PAGE.id);
});

test("shows a generic load error and retries without leaking the failure detail", async () => {
  pages.get
    .mockRejectedValueOnce(new Error("Internal storage failure detail"))
    .mockResolvedValueOnce(saved("Recovered document"));
  renderWithProps(ChatDocumentPreview, { page: PAGE, onOpenPage: vi.fn() });
  await flush(3);
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t load this document.");
  expect(screen.queryByText(/Internal storage/)).toBeNull();
  const originalSignal = pages.get.mock.calls[0]?.[1]?.signal;

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(originalSignal?.aborted).toBe(true);
  await flush(3);
  expect(pages.get).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Recovered document")).toBeTruthy();
  expect(pages.get.mock.calls[1]?.[1]?.signal).not.toBe(originalSignal);
});

test("shows an empty state for a saved document with only whitespace", async () => {
  pages.get.mockResolvedValueOnce(saved(" \n\t "));
  renderWithProps(ChatDocumentPreview, { page: PAGE, onOpenPage: vi.fn() });
  await flush(3);
  expect(screen.getByText("This document is empty.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: PAGE.title })).toBeTruthy();
  expect(screen.getByText("v1 · Updated by bot")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a superseded response or failure cannot replace the current page", async () => {
  const old = pending();
  const replaced = pending();
  const current = pending();
  pages.get
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(replaced.promise)
    .mockReturnValueOnce(current.promise);
  const onOpenPage = vi.fn();
  const view = renderWithProps(ChatDocumentPreview, { page: PAGE, onOpenPage });
  const firstSignal = pages.get.mock.calls[0]?.[1]?.signal;
  view.setProps({ page: { ...PAGE, revision: 2 } });
  expect(firstSignal?.aborted).toBe(true);
  const secondSignal = pages.get.mock.calls[1]?.[1]?.signal;
  const nextPage = { ...PAGE, id: "another-page", spaceId: "another-space", title: "Next page" };
  view.setProps({ page: nextPage });
  expect(secondSignal?.aborted).toBe(true);

  current.resolve(saved("Current content", nextPage));
  await flush(3);
  old.resolve(saved("Stale content"));
  replaced.reject(new Error("Stale failure"));
  await flush(3);
  expect(screen.getByText("Current content")).toBeTruthy();
  expect(screen.queryByText("Stale content")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open in Spaces" }));
  expect(onOpenPage).toHaveBeenCalledExactlyOnceWith(nextPage.spaceId, nextPage.id);
});

test("refreshes when the saved revision or Space change counter advances", async () => {
  pages.get
    .mockResolvedValueOnce(saved("First draft"))
    .mockResolvedValueOnce(saved("Edited draft", { revision: 2 }))
    .mockResolvedValueOnce(saved("Latest content", { revision: 3 }));
  const view = renderWithProps(ChatDocumentPreview, {
    page: PAGE,
    changes: 0,
    onOpenPage: vi.fn(),
  });
  await flush(3);
  expect(screen.getByText("First draft")).toBeTruthy();
  view.setProps({ page: { ...PAGE, revision: 2 } });
  await flush(3);
  expect(screen.getByText("Edited draft")).toBeTruthy();
  expect(screen.queryByText("First draft")).toBeNull();
  view.setProps({ changes: 1 });
  await flush(3);
  expect(screen.getByText("Latest content")).toBeTruthy();
  expect(screen.getByText("v3 · Updated by bot")).toBeTruthy();
  expect(pages.get).toHaveBeenCalledTimes(3);
  expect(pages.update).not.toHaveBeenCalled();
  expect(pages.create).not.toHaveBeenCalled();
});

test("aborts the pending read when its preview is closed", async () => {
  const request = pending();
  pages.get.mockReturnValueOnce(request.promise);
  const onOpenPage = vi.fn();
  const view = renderWithProps(ChatDocumentPreview, { page: PAGE, onOpenPage });
  const signal = pages.get.mock.calls[0]?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  view.unmount();
  expect(signal?.aborted).toBe(true);
  request.resolve(saved("Arrived after closing"));
  await flush(3);
  expect(view.container.textContent).toBe("");
  expect(onOpenPage).not.toHaveBeenCalled();
  expect(pages.update).not.toHaveBeenCalled();
});
