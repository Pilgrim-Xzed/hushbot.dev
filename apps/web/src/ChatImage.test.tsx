import type { MessageBlock } from "@hush/contracts";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ChatImage } from "./ChatImage";
import { Markdown } from "./lib/markdown";

type ImageBlock = Extract<MessageBlock, { kind: "image" }>;
const IMAGE: ImageBlock = {
  kind: "image",
  imageId: "sample-image",
  width: 1280,
  height: 800,
  mediaType: "image/png",
  alt: "Computer screenshot",
};
const createUrl = vi.fn(() => "blob:sample-capture");
const revokeUrl = vi.fn();
const png = () =>
  new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "Content-Type": "image/png" } });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  const NativeURL = URL;
  vi.stubGlobal(
    "URL",
    class extends NativeURL {
      static override createObjectURL = createUrl;
      static override revokeObjectURL = revokeUrl;
    },
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test("an owned screenshot keeps its aspect ratio, loads securely, expands, and restores focus on Escape", async () => {
  const fetchImage = vi.fn().mockImplementation(async () => png());
  vi.stubGlobal("fetch", fetchImage);
  const view = render(<ChatImage botId="sample-bot" image={IMAGE} />);
  expect(screen.getByRole("status").textContent).toBe("Loading image…");
  expect(view.container.querySelector("figure")?.style.aspectRatio).toBe("1280 / 800");
  const image = await screen.findByRole("img", { name: "Computer screenshot" });
  expect(fetchImage).toHaveBeenCalledExactlyOnceWith(
    "/chat-images/sample-bot/sample-image",
    expect.objectContaining({
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      signal: expect.any(AbortSignal),
    }),
  );
  expect(image.getAttribute("src")).toBe("blob:sample-capture");
  expect(image.getAttribute("loading")).toBe("lazy");
  expect(image.getAttribute("decoding")).toBe("async");
  fireEvent.load(image);
  expect(screen.queryByRole("status")).toBeNull();
  const trigger = screen.getByRole("button", { name: "Expand computer screenshot" });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog", { name: "Computer screenshot" });
  expect(within(dialog).getByRole("img").getAttribute("src")).toBe("blob:sample-capture");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close image" }));
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(fetchImage).toHaveBeenCalledOnce();
  view.unmount();
  expect(revokeUrl).toHaveBeenCalledExactlyOnceWith("blob:sample-capture");
  expect(fetchImage.mock.calls[0]?.[1].signal.aborted).toBe(true);
});

test("offscreen screenshots do not fetch until they approach the viewport", async () => {
  let intersect: IntersectionObserverCallback = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = disconnect;
      constructor(callback: IntersectionObserverCallback) {
        intersect = callback;
      }
    },
  );
  const fetchImage = vi.fn().mockImplementation(async () => png());
  vi.stubGlobal("fetch", fetchImage);
  render(<ChatImage botId="sample-bot" image={IMAGE} />);
  expect(fetchImage).not.toHaveBeenCalled();
  await act(async () =>
    intersect([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver),
  );
  expect(fetchImage).toHaveBeenCalledOnce();
  expect(disconnect).toHaveBeenCalled();
  expect(await screen.findByRole("img", { name: "Computer screenshot" })).toBeTruthy();
});

test.each([
  [404, "Image unavailable"],
  [410, "Image expired"],
])("a %s image response has an honest unavailable state", async (status, label) => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(null, { status: status as number })),
  );
  render(<ChatImage botId="sample-bot" image={IMAGE} />);
  expect(await screen.findByText(label as string)).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.queryByRole("button", { name: /Expand/ })).toBeNull();
  expect(createUrl).not.toHaveBeenCalled();
});

test("network or decoding failures allow retry and do not claim an image is ready", async () => {
  const fetchImage = vi
    .fn()
    .mockRejectedValueOnce(new Error("private transport detail"))
    .mockImplementation(async () => png());
  vi.stubGlobal("fetch", fetchImage);
  render(<ChatImage botId="sample-bot" image={IMAGE} />);
  expect(await screen.findByText("Couldn’t load image")).toBeTruthy();
  expect(screen.queryByText("private transport detail")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  const image = await screen.findByRole("img", { name: "Computer screenshot" });
  expect(
    (screen.getByRole("button", { name: "Expand computer screenshot" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.error(image);
  expect(screen.getByRole("status").textContent).toContain("Couldn’t load image");
  expect(screen.queryByRole("button", { name: /Expand/ })).toBeNull();
  expect(fetchImage).toHaveBeenCalledTimes(2);
});

test("HTML and SVG responses are rejected and Markdown images never start remote requests", async () => {
  const fetchImage = vi
    .fn()
    .mockResolvedValue(new Response("<svg />", { headers: { "Content-Type": "image/svg+xml" } }));
  vi.stubGlobal("fetch", fetchImage);
  const markdown = render(<Markdown source="![Remote image](https://example.com/track.png)" />);
  expect(screen.getByText("Remote image")).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
  expect(fetchImage).not.toHaveBeenCalled();
  markdown.unmount();
  render(<ChatImage botId="sample-bot" image={IMAGE} />);
  expect(await screen.findByText("Couldn’t load image")).toBeTruthy();
  expect(createUrl).not.toHaveBeenCalled();
  expect(fetchImage.mock.calls.every(([url]) => String(url).startsWith("/chat-images/"))).toBe(
    true,
  );
});

test("unmounting during an image fetch aborts it and never allocates a later object URL", async () => {
  let resolve: (response: Response) => void = () => {};
  const fetchImage = vi.fn().mockImplementation(
    () =>
      new Promise<Response>((done) => {
        resolve = done;
      }),
  );
  vi.stubGlobal("fetch", fetchImage);
  const view = render(<ChatImage botId="sample-bot" image={IMAGE} />);
  const signal = fetchImage.mock.calls[0]?.[1].signal as AbortSignal;
  view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => resolve(png()));
  expect(createUrl).not.toHaveBeenCalled();
});
