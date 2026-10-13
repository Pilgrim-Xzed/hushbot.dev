import type { PageSummary } from "@hush/contracts";
import { expect, test, vi } from "vitest";
import { createSpacePreviewReader, spacePreviewText } from "./space-preview";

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

test("samples use document text and omit remote Markdown destinations", () => {
  expect(
    spacePreviewText(
      "# Launch\n\n**A useful draft.**\n\n![Cover](https://example.com/track.png)\n[Read more](https://example.com)",
    ),
  ).toBe("Launch\n\nA useful draft.\n\nCover\nRead more");
  expect(spacePreviewText(" ")).toBe("");
  expect(spacePreviewText("x".repeat(100_000))).toHaveLength(520);
});

test("reads deduplicate by space, document and revision, retaining only a bounded sample cache", async () => {
  const read = vi.fn(async (page: PageSummary) => `${page.id} revision ${page.revision}`);
  const preview = createSpacePreviewReader(read);
  const first = preview(PAGE);
  const shared = preview(PAGE);
  expect(await first).toBe("sample-page revision 1");
  expect(await shared).toBe("sample-page revision 1");
  expect(await preview(PAGE)).toBe("sample-page revision 1");
  expect(read).toHaveBeenCalledTimes(1);
  expect(await preview({ ...PAGE, revision: 2 })).toBe("sample-page revision 2");
  await preview({ ...PAGE, spaceId: "another-space" });
  expect(read).toHaveBeenCalledTimes(3);
  for (let index = 0; index < 48; index += 1) await preview({ ...PAGE, id: `page-${index}` });
  await preview(PAGE);
  expect(read).toHaveBeenCalledTimes(52);
});

test("visible galleries run at most three reads at once and a failed read can retry", async () => {
  const finish: (() => void)[] = [];
  let active = 0;
  let peak = 0;
  const read = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        active += 1;
        peak = Math.max(active, peak);
        finish.push(() => {
          active -= 1;
          resolve("A draft");
        });
      }),
  );
  const preview = createSpacePreviewReader(read);
  const requests = Array.from({ length: 8 }, (_, index) =>
    preview({ ...PAGE, id: `page-${index}` }),
  );
  expect(read).toHaveBeenCalledTimes(3);
  for (let index = 0; index < requests.length; index += 1) {
    finish[index]?.();
    await requests[index];
  }
  expect(peak).toBe(3);
  const retryRead = vi
    .fn()
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValue("Recovered");
  const retry = createSpacePreviewReader(retryRead);
  await expect(retry(PAGE)).rejects.toThrow("Unavailable");
  await expect(retry(PAGE)).resolves.toBe("Recovered");
});

test("abandoned cards leave the queue and disposing a library cancels remaining work", async () => {
  const finish: ((value: string) => void)[] = [];
  const read = vi.fn(
    (_page: PageSummary, _signal: AbortSignal) =>
      new Promise<string>((resolve) => finish.push(resolve)),
  );
  const preview = createSpacePreviewReader(read);
  const controllers = Array.from({ length: 6 }, () => new AbortController());
  const results = Promise.allSettled(
    controllers.map((controller, index) =>
      preview({ ...PAGE, id: `page-${index}` }, controller.signal),
    ),
  );
  expect(read).toHaveBeenCalledTimes(3);
  controllers[3]!.abort();
  finish[0]!("Ready");
  await Promise.resolve();
  expect(read.mock.calls.map(([page]) => page.id)).toEqual([
    "page-0",
    "page-1",
    "page-2",
    "page-4",
  ]);
  preview.dispose();
  const settled = await results;
  expect(settled.filter((result) => result.status === "rejected")).toHaveLength(5);
  expect(read.mock.calls.every(([, signal]) => signal.aborted)).toBe(false);
  expect(read.mock.calls.slice(1).every(([, signal]) => signal.aborted)).toBe(true);
  for (const resolve of finish) resolve("Late");
  await Promise.resolve();
  expect(read).toHaveBeenCalledTimes(4);
  await expect(preview(PAGE)).rejects.toMatchObject({ name: "AbortError" });
});

test("one cancelled consumer does not cancel a shared preview", async () => {
  let complete: (text: string) => void = () => {};
  const read = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        complete = resolve;
      }),
  );
  const preview = createSpacePreviewReader(read);
  const controller = new AbortController();
  const first = preview(PAGE, controller.signal);
  const second = preview(PAGE);
  controller.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  complete("A shared draft");
  await expect(second).resolves.toBe("A shared draft");
  expect(read).toHaveBeenCalledTimes(1);
});
