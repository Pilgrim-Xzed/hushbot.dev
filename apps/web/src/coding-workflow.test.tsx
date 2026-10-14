import type {
  Bot,
  CodingConfig,
  CodingTask,
  CodingTaskSummary,
  CodingWorkspace,
} from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, expect, test, vi } from "vitest";
import { CodingWorkflow } from "./CodingWorkflow";
import { MarketingReviewProvider } from "./MarketingReview";
import { flush } from "./test-solid";

const coding = vi.hoisted(() => ({
  get: vi.fn(),
  task: vi.fn(),
  repositories: vi.fn(),
  configure: vi.fn(),
  respond: vi.fn(),
  cancel: vi.fn(),
  openPr: vi.fn(),
}));
const connections = vi.hoisted(() => ({ list: vi.fn(), begin: vi.fn() }));
vi.mock("./lib/rpc", () => ({ rpc: { coding, connections } }));
const AT = "2026-10-13T10:00:00.000Z";
const BOT: Bot = {
  id: "sample-bot",
  name: "Coder",
  description: "Repository work",
  character: "lens",
  createdAt: AT,
};
const REPOSITORY = { id: "42", fullName: "sample/product", defaultBranch: "main" };
const CONFIG: CodingConfig = {
  botId: BOT.id,
  connectionId: "sample-connection",
  repoId: REPOSITORY.id,
  fullName: REPOSITORY.fullName,
  baseBranch: "main",
  workingDirectory: "",
  allowedPaths: [],
  verificationCommands: ["pnpm test"],
  maxDurationMinutes: 15,
  maxSteps: 30,
  autopilot: { enabled: false, modes: ["fix", "review"], autoDraftPr: false, dailyRunCap: 2 },
  version: 3,
  createdAt: AT,
  updatedAt: AT,
};
const TASK: CodingTask = {
  id: "sample-task",
  botId: BOT.id,
  title: "Fix the sample total",
  mode: "fix",
  state: "ready",
  version: 7,
  repository: REPOSITORY,
  sourceSha: "a".repeat(40),
  review: null,
  progress: "Verified changes",
  pendingInput: null,
  result: {
    kind: "patch",
    summary: "The total now includes every item.",
    files: [
      {
        path: "src/total.ts",
        before: "return first",
        after: "<script>untrusted()</script>\nreturn total",
        mode: "100644",
      },
    ],
    findings: [],
    checks: [
      {
        id: "test",
        command: "pnpm test",
        status: "passed",
        exitCode: 0,
        durationMs: 42,
        output: "1 test passed",
        patchDigest: "b".repeat(64),
      },
    ],
    patchDigest: "b".repeat(64),
    limitations: ["External services were not exercised."],
  },
  delivery: { status: "awaiting_approval", pullRequest: null },
  error: null,
  createdAt: AT,
  updatedAt: AT,
};
function summary(task: CodingTask): CodingTaskSummary {
  return {
    ...task,
    result: task.result
      ? {
          kind: task.result.kind,
          summary: task.result.summary,
          fileCount: task.result.files.length,
          findingCount: task.result.findings.length,
          checkStatus: "passed",
        }
      : null,
  };
}
function workspace(task: CodingTask = TASK, config: CodingConfig | null = CONFIG): CodingWorkspace {
  return { config, tasks: [summary(task)], runtimeAvailable: true };
}
function useTask(task: CodingTask, config: CodingConfig | null = CONFIG) {
  coding.get.mockResolvedValue(workspace(task, config));
  coding.task.mockResolvedValue({ task });
}
beforeEach(() => {
  vi.resetAllMocks();
  useTask(structuredClone(TASK));
  connections.list.mockResolvedValue({
    connections: [
      {
        id: CONFIG.connectionId,
        botId: BOT.id,
        provider: "github",
        status: "connected",
        createdAt: AT,
        updatedAt: AT,
      },
    ],
    destinations: [],
  });
  coding.repositories.mockResolvedValue({ repositories: [REPOSITORY] });
});
function show(compact = false) {
  return render(() => (
    <MarketingReviewProvider scope={BOT.id} connectionSetup={{ bot: BOT, providers: ["github"] }}>
      <CodingWorkflow
        botId={BOT.id}
        compact={compact}
        block={compact ? undefined : { kind: "coding", id: "coding-card", taskId: TASK.id }}
      />
    </MarketingReviewProvider>
  ));
}
async function open(compact = false) {
  const trigger = await screen.findByRole("button", {
    name: compact ? "Repository work" : /Fix the sample total/,
  });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = within(await screen.findByRole("dialog", { name: "Repository work" }));
  await waitFor(() => expect(coding.task).toHaveBeenCalled());
  return { dialog, trigger };
}

test("the conversation entry is lazy and opens a preview without creating work", async () => {
  show(true);
  await flush();
  expect(coding.get).not.toHaveBeenCalled();
  const { dialog, trigger } = await open(true);
  expect(dialog.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe("true");
  expect(dialog.getByText(TASK.result!.summary)).toBeTruthy();
  expect(coding.openPr).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Close repository work" }));
  await flush(3);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test("files and check output render safely, with accessible keyboard tabs", async () => {
  show();
  await screen.findByRole("button", { name: /Fix the sample total/ });
  expect(coding.task).not.toHaveBeenCalled();
  const { dialog } = await open();
  fireEvent.click(dialog.getByRole("tab", { name: "Files · 1" }));
  expect(dialog.getByText(/<script>untrusted\(\)<\/script>/).textContent).toBe(
    TASK.result!.files[0]!.after,
  );
  expect(document.querySelector(".coding-diff script")).toBeNull();
  const files = dialog.getByRole("tab", { name: "Files · 1" });
  fireEvent.keyDown(files, { key: "ArrowRight" });
  expect(document.activeElement).toBe(dialog.getByRole("tab", { name: "Checks" }));
  expect(dialog.getByText("Passed")).toBeTruthy();
  expect(dialog.getByText("1 test passed")).toBeTruthy();
});

test("draft delivery binds the exact reviewed version and digest, and waits for confirmation", async () => {
  let finish!: (value: { task: CodingTask }) => void;
  coding.openPr.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  show();
  const { dialog } = await open();
  await waitFor(() =>
    expect(
      (dialog.getByRole("button", { name: "Create draft pull request" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Create draft pull request" }));
  expect(coding.openPr).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    taskId: TASK.id,
    expectedVersion: TASK.version,
    patchDigest: TASK.result!.patchDigest,
  });
  expect(dialog.queryByRole("link", { name: /View pull request/ })).toBeNull();
  expect((dialog.getByRole("button", { name: "Creating…" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  finish({
    task: {
      ...TASK,
      version: 8,
      delivery: {
        status: "delivered",
        pullRequest: {
          number: 4,
          headSha: "c".repeat(40),
          url: "https://github.com/sample/product/pull/4",
        },
      },
    },
  });
  expect(
    (await dialog.findByRole("link", { name: /View pull request/ })).getAttribute("href"),
  ).toBe("https://github.com/sample/product/pull/4");
});

test("repository setup resumes the original review and makes autopilot an explicit choice", async () => {
  const task: CodingTask = {
    ...TASK,
    mode: "review",
    state: "needs_setup",
    result: null,
    repository: null,
    delivery: { status: "none", pullRequest: null },
  };
  useTask(task, null);
  coding.configure.mockResolvedValue(
    workspace({ ...task, state: "queued", repository: REPOSITORY }, CONFIG),
  );
  show();
  const { dialog } = await open();
  fireEvent.click(dialog.getByRole("button", { name: "Choose repository" }));
  await dialog.findByRole("option", { name: REPOSITORY.fullName });
  expect(coding.repositories).toHaveBeenCalledWith({
    botId: BOT.id,
    connectionId: CONFIG.connectionId,
    mode: "review",
  });
  fireEvent.change(dialog.getByLabelText("Repository"), {
    target: { value: `${CONFIG.connectionId}:${REPOSITORY.id}` },
  });
  expect((dialog.getByLabelText("Base branch") as HTMLInputElement).value).toBe("main");
  fireEvent.click(dialog.getByRole("button", { name: "Use repository & continue" }));
  await waitFor(() => expect(coding.configure).toHaveBeenCalledOnce());
  expect(coding.configure.mock.calls[0]![0]).toMatchObject({
    botId: BOT.id,
    repoId: REPOSITORY.id,
    connectionId: CONFIG.connectionId,
    expectedVersion: null,
    resumeTaskId: TASK.id,
    autopilot: { enabled: false, autoDraftPr: false },
  });
  await dialog.findByText("Queued");
  expect(coding.openPr).not.toHaveBeenCalled();
});

test("GitHub installation stays in the same sidebar and returns to the pending task setup", async () => {
  useTask({ ...TASK, state: "needs_setup", result: null }, null);
  connections.list.mockResolvedValue({ connections: [], destinations: [] });
  show();
  const { dialog } = await open();
  fireEvent.click(dialog.getByRole("button", { name: "Choose repository" }));
  fireEvent.click(dialog.getByRole("button", { name: "Connect GitHub" }));
  await dialog.findByText("Install the GitHub App on selected repositories.");
  connections.list.mockResolvedValue({
    connections: [{ id: CONFIG.connectionId, provider: "github", status: "connected" }],
    destinations: [],
  });
  fireEvent.click(dialog.getByRole("button", { name: "Back to setup" }));
  await dialog.findByRole("option", { name: REPOSITORY.fullName });
  expect(dialog.getByRole("button", { name: "Use repository & continue" })).toBeTruthy();
});

test("permission replies are once-only, tied to the current task and input", async () => {
  const task: CodingTask = {
    ...TASK,
    state: "waiting",
    result: null,
    pendingInput: {
      kind: "permission",
      id: "permission-1",
      title: "Run the project check",
      detail: "pnpm test",
    },
    delivery: { status: "none", pullRequest: null },
  };
  useTask(task);
  coding.respond.mockResolvedValue({
    task: { ...task, version: 8, state: "running", pendingInput: null },
  });
  show();
  const { dialog } = await open();
  fireEvent.click(await dialog.findByRole("button", { name: "Allow once" }));
  expect(coding.respond).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    taskId: TASK.id,
    expectedVersion: 7,
    inputId: "permission-1",
    decision: "once",
  });
  await waitFor(() => expect(dialog.queryByRole("button", { name: "Allow once" })).toBeNull());
});

test("questions submit chosen answers without mixing a single choice with a custom answer", async () => {
  const task: CodingTask = {
    ...TASK,
    state: "waiting",
    result: null,
    pendingInput: {
      kind: "question",
      id: "question-1",
      questions: [
        {
          question: "Which format?",
          multiple: false,
          options: [{ label: "JSON", description: "Structured response" }],
        },
      ],
    },
    delivery: { status: "none", pullRequest: null },
  };
  useTask(task);
  coding.respond.mockResolvedValue({
    task: { ...task, version: 8, state: "running", pendingInput: null },
  });
  show();
  const { dialog } = await open();
  fireEvent.click(await dialog.findByRole("radio", { name: "JSON" }));
  fireEvent.input(dialog.getByLabelText("Your answer"), { target: { value: "CSV" } });
  expect((dialog.getByRole("radio") as HTMLInputElement).checked).toBe(false);
  fireEvent.click(dialog.getByRole("button", { name: "Continue" }));
  expect(coding.respond).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    taskId: TASK.id,
    expectedVersion: 7,
    inputId: "question-1",
    answers: [["CSV"]],
  });
});

test("stop waits for the server and never claims cancellation on a failed request", async () => {
  const task: CodingTask = {
    ...TASK,
    state: "running",
    result: null,
    delivery: { status: "none", pullRequest: null },
  };
  useTask(task);
  coding.cancel.mockRejectedValue(new ORPCError("CONFLICT"));
  show();
  const { dialog } = await open();
  fireEvent.click(dialog.getByRole("button", { name: "Stop task" }));
  await dialog.findByText("This task changed. Refresh before continuing.");
  expect(coding.cancel).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    taskId: TASK.id,
    expectedVersion: 7,
  });
  expect(dialog.queryByText("Stopped")).toBeNull();
});

test("an older chat card resolves its saved task after it leaves recent work", async () => {
  coding.get.mockResolvedValue({ ...workspace(), tasks: [] });
  show();
  await screen.findByRole("button", { name: /Fix the sample total/ });
  expect(coding.task).toHaveBeenCalledWith({ botId: BOT.id, taskId: TASK.id });
  const { dialog } = await open();
  await dialog.findByText(TASK.result!.summary);
});

test("review findings link to the pinned source revision and unsafe delivery URLs stay hidden", async () => {
  const task: CodingTask = {
    ...TASK,
    mode: "review",
    review: {
      number: 3,
      baseSha: "a".repeat(40),
      headSha: "c".repeat(40),
      mergeBaseSha: "d".repeat(40),
    },
    result: {
      ...TASK.result!,
      kind: "review",
      files: [],
      findings: [
        {
          id: "finding-1",
          title: "Dropped value",
          body: "The removed value is still required.",
          severity: "high",
          path: "src/total.ts",
          line: 9,
          side: "base",
        },
      ],
    },
    delivery: {
      status: "delivered",
      pullRequest: { number: 3, headSha: "c".repeat(40), url: "javascript:alert(1)" },
    },
  };
  useTask(task);
  show();
  const { dialog } = await open();
  fireEvent.click(dialog.getByRole("tab", { name: "Findings · 1" }));
  expect((await dialog.findByRole("link", { name: "src/total.ts:9 ↗" })).getAttribute("href")).toBe(
    `https://github.com/sample/product/blob/${"d".repeat(40)}/src/total.ts#L9`,
  );
  expect(dialog.queryByRole("link", { name: /View pull request/ })).toBeNull();
});
