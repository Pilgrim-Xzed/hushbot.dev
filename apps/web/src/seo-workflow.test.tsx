import type { Bot, SeoBinding, SeoChange, SeoWorkspace } from "@hush/contracts";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, expect, test, vi } from "vitest";
import { MarketingReviewProvider } from "./MarketingReview";
import { SeoWorkflow, seoDiff } from "./SeoWorkflow";
import { flush } from "./test-solid";

const seo = vi.hoisted(() => ({
  get: vi.fn(),
  change: vi.fn(),
  repositories: vi.fn(),
  bindRepository: vi.fn(),
  openPr: vi.fn(),
  refresh: vi.fn(),
  configureAutopilot: vi.fn(),
}));
const connections = vi.hoisted(() => ({ list: vi.fn(), begin: vi.fn() }));
vi.mock("./lib/rpc", () => ({ rpc: { seo, connections } }));
const AT = "2026-10-13T10:00:00.000Z";
const BOT: Bot = {
  id: "sample-cmo",
  name: "CMO",
  description: "Sample marketing bot",
  character: "lens",
  createdAt: AT,
  templateId: "cmo",
};
const BINDING: SeoBinding = {
  botId: BOT.id,
  connectionId: "sample-connection",
  repoId: "42",
  fullName: "sample/product",
  baseBranch: "main",
  siteRoot: "site",
  siteUrl: "https://example.com",
  autopilot: { enabled: false, weeklyPrCap: 2 },
  version: 3,
  createdAt: AT,
  updatedAt: AT,
};
const CHANGE: SeoChange = {
  id: "sample-change",
  botId: BOT.id,
  repository: {
    connectionId: BINDING.connectionId,
    repoId: BINDING.repoId,
    fullName: BINDING.fullName,
    baseBranch: BINDING.baseBranch,
    siteRoot: BINDING.siteRoot,
    siteUrl: BINDING.siteUrl,
  },
  risk: "routine",
  bindingVersion: 3,
  title: "Clarify the homepage title",
  summary: "Make the homepage title match the product’s purpose.",
  sourceSha: "a".repeat(40),
  branch: "hush/seo-sample",
  files: [
    {
      path: "site/index.html",
      before: "<title>Home</title>",
      after: "<title>Sample product</title>",
    },
  ],
  checks: [
    { id: "scope", status: "passed", label: "Repository scope" },
    { id: "build", status: "not_run", label: "Project build" },
  ],
  expectations: [{ path: "/", kind: "title", value: "Sample product" }],
  liveBaseline: "different",
  approval: null,
  deliveryAttempts: 0,
  nextAttemptAt: null,
  status: "prepared",
  blockedReason: null,
  pullRequest: null,
  mergeSha: null,
  deploymentUrl: null,
  autopilotReservedAt: null,
  lastCheckedAt: null,
  createdAt: AT,
  updatedAt: AT,
  version: 7,
};
const WORKSPACE: SeoWorkspace = {
  binding: BINDING,
  changes: [{ ...CHANGE, files: CHANGE.files.map(({ path }) => ({ path })) }],
  weeklyPrsUsed: 0,
  schedule: null,
  defaultTimeZone: "UTC",
  autopilotPaused: false,
};
beforeEach(() => {
  vi.resetAllMocks();
  seo.get.mockResolvedValue(structuredClone(WORKSPACE));
  seo.change.mockResolvedValue({ change: structuredClone(CHANGE) });
  connections.list.mockResolvedValue({
    connections: [{ id: "sample-connection", provider: "github", status: "connected" }],
    destinations: [],
  });
  seo.repositories.mockResolvedValue({
    repositories: [{ id: "42", fullName: "sample/product", defaultBranch: "main" }],
  });
});
function show(block = false) {
  const request = vi.fn().mockResolvedValue(undefined);
  render(() => (
    <MarketingReviewProvider
      scope={BOT.id}
      cmo={BOT.id}
      connectionSetup={{ bot: BOT, providers: ["github"] }}
      onRequestSeo={request}
    >
      <SeoWorkflow
        botId={BOT.id}
        block={
          block
            ? { kind: "seo", id: "seo-review", purpose: "review", changeId: CHANGE.id }
            : undefined
        }
      />
    </MarketingReviewProvider>
  ));
  return request;
}
async function open() {
  fireEvent.click(screen.getByRole("button", { name: "SEO fixes" }));
  const dialog = within(await screen.findByRole("dialog", { name: "SEO fixes" }));
  await waitFor(() =>
    expect(
      (dialog.getByRole("button", { name: "Create pull request" }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  return dialog;
}

test("opens the actual preview first, with bounded file diffs and honest check state", async () => {
  show();
  const dialog = await open();
  expect(dialog.getByRole("tab", { name: "Preview" }).getAttribute("aria-selected")).toBe("true");
  expect(dialog.getByText("Sample product")).toBeTruthy();
  expect(seo.openPr).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("tab", { name: "Files · 1" }));
  fireEvent.click(dialog.getByRole("button", { name: /site\/index.html/ }));
  expect(dialog.getByLabelText("File changes").textContent).toContain("− <title>Home</title>");
  expect(dialog.getByLabelText("File changes").textContent).toContain(
    "+ <title>Sample product</title>",
  );
  expect(dialog.queryByText("Sample product")).toBeNull();
  fireEvent.click(dialog.getByRole("tab", { name: "Checks" }));
  expect(dialog.getByText("Not run")).toBeTruthy();
  expect(dialog.getByText("Passed")).toBeTruthy();
});

test("PR creation binds the reviewed version and waits for the server before claiming success", async () => {
  show();
  const dialog = await open();
  let complete: (() => void) | undefined;
  seo.openPr.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = () => resolve({ change: CHANGE });
      }),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Create pull request" }));
  expect(seo.openPr).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    changeId: CHANGE.id,
    expectedVersion: 7,
  });
  expect(dialog.queryByRole("link", { name: /View pull request/ })).toBeNull();
  seo.get.mockResolvedValue({
    ...WORKSPACE,
    changes: [
      {
        ...CHANGE,
        status: "pr_open",
        pullRequest: {
          number: 9,
          url: "https://github.com/sample/product/pull/9",
          headSha: "b".repeat(40),
        },
      },
    ],
  });
  complete?.();
  expect(await dialog.findByRole("link", { name: /View pull request/ })).toBeTruthy();
  expect(dialog.queryByRole("button", { name: "Create pull request" })).toBeNull();
});

test("a failed request retains its confirmed state and never claims a pull request exists", async () => {
  show();
  const dialog = await open();
  seo.openPr.mockRejectedValue(new Error("untrusted provider output"));
  fireEvent.click(dialog.getByRole("button", { name: "Create pull request" }));
  expect(await dialog.findByRole("alert")).toBeTruthy();
  expect(dialog.queryByText("untrusted provider output")).toBeNull();
  expect(dialog.queryByRole("link", { name: /View pull request/ })).toBeNull();
});

test("a merge never claims deployment or live verification", async () => {
  seo.get.mockResolvedValue({
    ...WORKSPACE,
    changes: [
      {
        ...CHANGE,
        status: "merged",
        mergeSha: "c".repeat(40),
        pullRequest: {
          number: 9,
          url: "https://github.com/sample/product/pull/9",
          headSha: "b".repeat(40),
        },
      },
    ],
  });
  show();
  fireEvent.click(screen.getByRole("button", { name: "SEO fixes" }));
  const dialog = within(await screen.findByRole("dialog", { name: "SEO fixes" }));
  expect(
    await dialog.findByText("Merged into the repository. Deployment has not been confirmed."),
  ).toBeTruthy();
  const steps = within(dialog.getByRole("list", { name: "Change progress" })).getAllByRole(
    "listitem",
  );
  expect(steps[2]?.getAttribute("aria-current")).toBe("step");
  expect(steps[3]?.hasAttribute("data-reached")).toBe(false);
  expect(steps[4]?.hasAttribute("data-reached")).toBe(false);
  expect(dialog.queryByRole("button", { name: "Create pull request" })).toBeNull();
});

test("enabling SEO autopilot is an explicit capped approval, and turning off waits for confirmation", async () => {
  show();
  const dialog = await open();
  fireEvent.click(dialog.getByRole("button", { name: "Set up autopilot" }));
  expect(seo.configureAutopilot).not.toHaveBeenCalled();
  fireEvent.change(dialog.getByLabelText("Pull requests per week"), { target: { value: "1" } });
  seo.configureAutopilot.mockResolvedValue({ binding: BINDING });
  seo.get.mockResolvedValue({
    ...WORKSPACE,
    binding: { ...BINDING, version: 4, autopilot: { enabled: true, weeklyPrCap: 1 } },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Allow SEO pull requests" }));
  expect(seo.configureAutopilot).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    enabled: true,
    weeklyPrCap: 1,
    expectedVersion: 3,
  });
  fireEvent.click(await dialog.findByRole("button", { name: "Turn off" }));
  expect(seo.configureAutopilot).toHaveBeenLastCalledWith({
    botId: BOT.id,
    enabled: false,
    weeklyPrCap: 1,
    expectedVersion: 4,
  });
});

test("binding is separate from running the bot and uses selected repository scope", async () => {
  seo.get.mockResolvedValue({ ...WORKSPACE, binding: null, changes: [] });
  const request = show();
  fireEvent.click(screen.getByRole("button", { name: "SEO fixes" }));
  const dialog = within(await screen.findByRole("dialog", { name: "SEO fixes" }));
  await waitFor(() => expect(dialog.getByRole("option", { name: "sample/product" })).toBeTruthy());
  fireEvent.change(dialog.getByLabelText("Repository"), {
    target: { value: "sample-connection:42" },
  });
  expect((dialog.getByLabelText("Base branch") as HTMLInputElement).value).toBe("main");
  fireEvent.input(dialog.getByLabelText("Site folder"), { target: { value: "site" } });
  fireEvent.input(dialog.getByLabelText("Live website"), {
    target: { value: "https://example.com" },
  });
  seo.bindRepository.mockResolvedValue({ binding: BINDING });
  seo.get.mockResolvedValue({ ...WORKSPACE, changes: [] });
  fireEvent.click(dialog.getByRole("button", { name: "Use repository" }));
  expect(seo.bindRepository).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    connectionId: "sample-connection",
    repoId: "42",
    baseBranch: "main",
    siteRoot: "site",
    siteUrl: "https://example.com",
    expectedVersion: null,
  });
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(await dialog.findByRole("button", { name: "Prepare fixes" }));
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
});

test("a message review never substitutes another change for a missing referenced one", async () => {
  seo.get.mockResolvedValue({ ...WORKSPACE, changes: [{ ...CHANGE, id: "a-different-change" }] });
  show(true);
  await flush(3);
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  const dialog = within(await screen.findByRole("dialog", { name: "SEO fixes" }));
  expect(await dialog.findByText("Change unavailable")).toBeTruthy();
  expect(dialog.queryByRole("button", { name: "Create pull request" })).toBeNull();
});

test("failed checks withhold PR creation and unsafe provider URLs never become links", async () => {
  seo.get.mockResolvedValue({
    ...WORKSPACE,
    changes: [
      {
        ...CHANGE,
        checks: [{ id: "scope", status: "failed", label: "Repository scope" }],
        pullRequest: { number: 1, url: "javascript:alert(1)", headSha: "b".repeat(40) },
        deploymentUrl: "https://user:pass@example.com/",
      },
    ],
  });
  show();
  fireEvent.click(screen.getByRole("button", { name: "SEO fixes" }));
  const dialog = within(await screen.findByRole("dialog", { name: "SEO fixes" }));
  await dialog.findByText("Clarify the homepage title");
  expect(dialog.queryByRole("button", { name: "Create pull request" })).toBeNull();
  expect(dialog.queryByRole("link")).toBeNull();
});

test("diff preserves the changed lines while bounding unchanged context", () => {
  expect(seoDiff("one\ntwo\nthree", "one\nnew\nthree")).toEqual([
    { kind: "same", text: "one" },
    { kind: "removed", text: "two" },
    { kind: "added", text: "new" },
    { kind: "same", text: "three" },
  ]);
  expect(seoDiff(null, "new file")).toEqual([{ kind: "added", text: "new file" }]);
});

test("keyboard navigation moves focus between the review tabs", async () => {
  show();
  const dialog = await open();
  const preview = dialog.getByRole("tab", { name: "Preview" });
  preview.focus();
  fireEvent.keyDown(preview, { key: "ArrowRight" });
  expect(document.activeElement).toBe(dialog.getByRole("tab", { name: "Files · 1" }));
  fireEvent.keyDown(document.activeElement!, { key: "End" });
  expect(document.activeElement).toBe(dialog.getByRole("tab", { name: "Checks" }));
  expect(dialog.getByRole("tabpanel", { name: "Checks" })).toBeTruthy();
});

test("a saved delivery attempt cannot be approved again while its retry is pending", async () => {
  seo.get.mockResolvedValue({
    ...WORKSPACE,
    changes: [
      {
        ...CHANGE,
        approval: { authority: "owner", at: AT },
        deliveryAttempts: 1,
        nextAttemptAt: "2026-10-13T10:05:00.000Z",
      },
    ],
  });
  show();
  fireEvent.click(screen.getByRole("button", { name: "SEO fixes" }));
  const dialog = within(await screen.findByRole("dialog", { name: "SEO fixes" }));
  expect(await dialog.findByText(/pull request attempt is saved/)).toBeTruthy();
  expect(dialog.queryByRole("button", { name: "Create pull request" })).toBeNull();
  expect(dialog.queryByRole("link", { name: /View pull request/ })).toBeNull();
});

test("GitHub setup stays beside the task and preserves unsaved site details", async () => {
  seo.get.mockResolvedValue({ ...WORKSPACE, binding: null, changes: [] });
  connections.list.mockResolvedValue({ connections: [], destinations: [] });
  show();
  fireEvent.click(screen.getByRole("button", { name: "SEO fixes" }));
  const dialog = within(await screen.findByRole("dialog", { name: "SEO fixes" }));
  fireEvent.input(await dialog.findByLabelText("Live website"), {
    target: { value: "https://example.org" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Connect GitHub" }));
  expect(await dialog.findByText("Install the GitHub App on selected repositories.")).toBeTruthy();
  expect(connections.begin).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Back to setup" }));
  expect(((await dialog.findByLabelText("Live website")) as HTMLInputElement).value).toBe(
    "https://example.org",
  );
});

test("autopilot consent shows the server timezone before any authorization", async () => {
  seo.get.mockResolvedValue({ ...WORKSPACE, defaultTimeZone: "Europe/London" });
  show();
  const dialog = await open();
  fireEvent.click(dialog.getByRole("button", { name: "Set up autopilot" }));
  expect(dialog.getByText(/Run an SEO review: Mondays · 9:00 AM · Europe\/London/)).toBeTruthy();
  expect(dialog.getByText(/Open up to 2 routine draft pull requests per week/)).toBeTruthy();
  expect(seo.configureAutopilot).not.toHaveBeenCalled();
});

test("global pause remains visible even while repository autopilot is allowed", async () => {
  seo.get.mockResolvedValue({
    ...WORKSPACE,
    binding: { ...BINDING, autopilot: { enabled: true, weeklyPrCap: 2 } },
    autopilotPaused: true,
    schedule: {
      id: "sample-schedule",
      enabled: true,
      days: ["mon"],
      time: "09:00",
      timeZone: "UTC",
      nextRunAt: "2026-10-19T09:00:00.000Z",
    },
  });
  show();
  const dialog = await open();
  expect(dialog.getByText("Paused")).toBeTruthy();
  expect(dialog.queryByText("On", { exact: true })).toBeNull();
  expect(dialog.queryByText(/Next /)).toBeNull();
  expect(dialog.getByRole("button", { name: "Turn off" })).toBeTruthy();
});

test("chat cards load summaries only and reuse one reviewed version after reopening", async () => {
  show(true);
  await screen.findByText(CHANGE.title);
  expect(seo.change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  const dialog = within(await screen.findByRole("dialog", { name: "SEO fixes" }));
  await waitFor(() =>
    expect(seo.change).toHaveBeenCalledExactlyOnceWith({
      botId: BOT.id,
      changeId: CHANGE.id,
    }),
  );
  fireEvent.click(dialog.getByRole("tab", { name: "Diff" }));
  expect(await dialog.findByLabelText("File changes")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Close SEO fixes" }));
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  await flush(4);
  expect(seo.change).toHaveBeenCalledOnce();
});

test("preview stays usable while exact file changes load, and approval waits for them", async () => {
  let complete: ((result: { change: SeoChange }) => void) | undefined;
  seo.change.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  show();
  fireEvent.click(screen.getByRole("button", { name: "SEO fixes" }));
  const dialog = within(await screen.findByRole("dialog", { name: "SEO fixes" }));
  expect(await dialog.findByText("Sample product")).toBeTruthy();
  expect(
    (dialog.getByRole("button", { name: "Create pull request" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.click(dialog.getByRole("tab", { name: "Files · 1" }));
  expect(dialog.getByRole("status").textContent).toBe("Loading file changes…");
  fireEvent.focus(window);
  await flush(4);
  expect(seo.change).toHaveBeenCalledOnce();
  complete?.({ change: CHANGE });
  expect(await dialog.findByRole("button", { name: /site\/index.html/ })).toBeTruthy();
});

test("a summary version change loads new details and never retains the old diff", async () => {
  show();
  const dialog = await open();
  fireEvent.click(dialog.getByRole("tab", { name: "Diff" }));
  expect(dialog.getByLabelText("File changes").textContent).toContain("Sample product");
  const updated = {
    ...CHANGE,
    version: 8,
    files: [{ ...CHANGE.files[0]!, after: "<title>Updated product</title>" }],
  };
  seo.get.mockResolvedValue({
    ...WORKSPACE,
    changes: [{ ...updated, files: updated.files.map(({ path }) => ({ path })) }],
  });
  seo.change.mockResolvedValue({ change: updated });
  fireEvent.focus(window);
  await waitFor(() =>
    expect(dialog.getByLabelText("File changes").textContent).toContain("Updated product"),
  );
  expect(seo.change).toHaveBeenCalledTimes(2);
  expect(dialog.getByLabelText("File changes").textContent).not.toContain("Sample product");
});

test("an older detail response cannot replace the newly selected review", async () => {
  const second = {
    ...CHANGE,
    id: "second-change",
    title: "Second review",
    files: [{ ...CHANGE.files[0]!, after: "<title>Second product</title>" }],
  };
  seo.get.mockResolvedValue({
    ...WORKSPACE,
    changes: [
      WORKSPACE.changes[0],
      { ...second, files: second.files.map(({ path }) => ({ path })) },
    ],
  });
  let firstComplete: ((result: { change: SeoChange }) => void) | undefined;
  seo.change.mockImplementation(({ changeId }) =>
    changeId === CHANGE.id
      ? new Promise((resolve) => {
          firstComplete = resolve;
        })
      : Promise.resolve({ change: second }),
  );
  show();
  fireEvent.click(screen.getByRole("button", { name: "SEO fixes" }));
  const dialog = within(await screen.findByRole("dialog", { name: "SEO fixes" }));
  fireEvent.change(await dialog.findByLabelText("Review"), { target: { value: second.id } });
  await waitFor(() => expect(seo.change).toHaveBeenCalledTimes(2));
  fireEvent.click(dialog.getByRole("tab", { name: "Diff" }));
  await waitFor(() =>
    expect(dialog.getByLabelText("File changes").textContent).toContain("Second product"),
  );
  firstComplete?.({ change: CHANGE });
  await flush(3);
  expect(dialog.getByLabelText("File changes").textContent).toContain("Second product");
  expect(dialog.getByLabelText("File changes").textContent).not.toContain("Sample product");
});

test("failed file reads keep preview available and retry without exposing provider errors", async () => {
  seo.change.mockRejectedValueOnce(new Error("private provider response"));
  show();
  fireEvent.click(screen.getByRole("button", { name: "SEO fixes" }));
  const dialog = within(await screen.findByRole("dialog", { name: "SEO fixes" }));
  expect(await dialog.findByText("Couldn’t load file changes. Try again.")).toBeTruthy();
  expect(dialog.getByText("Sample product")).toBeTruthy();
  expect(dialog.queryByText("private provider response")).toBeNull();
  expect(
    (dialog.getByRole("button", { name: "Create pull request" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "Retry file changes" }));
  await waitFor(() =>
    expect(
      (dialog.getByRole("button", { name: "Create pull request" }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  expect(seo.change).toHaveBeenCalledTimes(2);
});
