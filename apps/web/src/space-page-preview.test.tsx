import type { PageSummary } from "@hush/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { SpacePagePreview } from "./SpacePagePreview";
import { flush, renderWithProps } from "./test-solid";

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

afterEach(() => vi.unstubAllGlobals());

test("previews wait for visibility and render hostile text without active markup", async () => {
  let intersect: IntersectionObserverCallback = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        intersect = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  const text = '<img src="https://example.com/tracker.png" onerror="alert(1)">';
  const read = vi.fn(async (_page: PageSummary, _signal?: AbortSignal) => text);
  const view = renderWithProps(SpacePagePreview, { page: PAGE, read });
  expect(read).not.toHaveBeenCalled();
  intersect([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
  await flush(3);
  expect(read).toHaveBeenCalledTimes(1);
  expect(view.container.textContent).toBe(text);
  expect(view.container.querySelector("img, a, script")).toBeNull();
  expect(view.container.querySelector("[aria-hidden=true]")).toBeTruthy();
  intersect([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver);
  expect(read.mock.calls[0]?.[1]?.aborted).toBe(true);
  view.unmount();
  expect(disconnect).toHaveBeenCalledTimes(1);
});

test("a late old revision cannot overwrite the current preview", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const resolve: ((body: string) => void)[] = [];
  const read = vi.fn(() => new Promise<string>((done) => resolve.push(done)));
  const view = renderWithProps(SpacePagePreview, { page: PAGE, read });
  view.setProps({ page: { ...PAGE, revision: 2 } });
  resolve[1]?.("Fresh draft");
  await flush(3);
  resolve[0]?.("Stale draft");
  await flush(3);
  expect(view.container.textContent).toBe("Fresh draft");
});

test("failed and empty previews leave the document card readable", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const read = vi.fn().mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValue("");
  const view = renderWithProps(SpacePagePreview, { page: PAGE, read });
  await flush(3);
  expect(view.container.textContent).toBe("Open to read");
  view.setProps({ page: { ...PAGE, revision: 2 } });
  await flush(3);
  expect(view.container.textContent).toBe("A blank page");
});
