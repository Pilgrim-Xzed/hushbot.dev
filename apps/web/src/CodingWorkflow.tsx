import type {
  CodingBlock,
  CodingFinding,
  CodingInput,
  CodingMode,
  CodingRepository,
  CodingRespondInput,
  CodingTask,
  CodingTaskSummary,
  CodingWorkspace,
} from "@hush/contracts";
import { CodingConfigureInputSchema } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { AppGlyph } from "./ConnectApps";
import { ConnectionsView } from "./ConnectionsView";
import { rpc } from "./lib/rpc";
import { createEventListener } from "./lib/solid";
import { useMarketingReview } from "./MarketingReview";
import "./coding-workflow.css";

type RepositoryChoice = CodingRepository & { connectionId: string };
type ReviewTab = "overview" | "findings" | "files" | "checks";
const TABS: readonly ReviewTab[] = ["overview", "findings", "files", "checks"];
const MODES: CodingMode[] = [
  "fix",
  "implement",
  "review",
  "investigate",
  "refactor",
  "tests",
  "docs",
];
const STATUS: Record<CodingTask["state"], string> = {
  needs_setup: "Choose a repository",
  queued: "Queued",
  starting: "Starting",
  running: "Working",
  waiting: "Waiting for you",
  verifying: "Checking changes",
  ready: "Ready",
  failed: "Needs attention",
  cancelled: "Stopped",
};
const CHECK = {
  passed: "Passed",
  failed: "Failed",
  not_run: "Not run",
  timed_out: "Timed out",
} as const;
const ERROR = {
  connection: "Reconnect GitHub to continue.",
  runtime: "The coding engine is unavailable.",
  source: "The repository could not be read.",
  scope: "The changes exceeded the allowed scope.",
  timeout: "The task reached its time limit.",
  verification: "The changes could not be verified.",
  stale: "The repository changed. Ask your bot for a fresh review.",
  quota: "The coding limit is reached.",
  paused: "Coding work is paused.",
  submission_unknown:
    "The engine has not confirmed this task. Check its status before starting again.",
  delivery: "The pull request has not been confirmed. Check its status before trying again.",
} as const;
const active = (task: CodingTaskSummary | undefined) =>
  task !== undefined &&
  ["queued", "starting", "running", "waiting", "verifying"].includes(task.state);

function failure(error: unknown): string {
  if (error instanceof ORPCError) {
    if (error.code === "CONFLICT") return "This task changed. Refresh before continuing.";
    if (error.code === "BAD_REQUEST") return "Check the repository settings and try again.";
    if (error.code === "SERVICE_UNAVAILABLE" || error.code === "PROVIDER_UNAVAILABLE")
      return "Coding is not available on this server.";
  }
  return "Couldn’t confirm the change. Refresh and try again.";
}

function pullRequestHref(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function summarize(task: CodingTask): CodingTaskSummary {
  return {
    ...task,
    result: task.result
      ? {
          kind: task.result.kind,
          summary: task.result.summary,
          fileCount: task.result.files.length,
          findingCount: task.result.findings.length,
          checkStatus: task.result.checks.some(
            (check) => check.status === "failed" || check.status === "timed_out",
          )
            ? "failed"
            : task.result.checks.length &&
                task.result.checks.every((check) => check.status === "passed")
              ? "passed"
              : "not_run",
        }
      : null,
  };
}

function findingHref(task: CodingTask | undefined, finding: CodingFinding): string | undefined {
  if (!task?.repository) return undefined;
  const sha =
    finding.side === "base" ? task.review?.mergeBaseSha : (task.review?.headSha ?? task.sourceSha);
  if (!sha) return undefined;
  return `https://github.com/${task.repository.fullName}/blob/${sha}/${finding.path.split("/").map(encodeURIComponent).join("/")}#L${finding.line}`;
}

/** One durable task in chat; source bodies are read only while its review is open. */
export function CodingWorkflow(props: {
  botId: string;
  block?: CodingBlock | undefined;
  disabled?: boolean | undefined;
  /** Settings entry beside the composer, without fetching work until opened. */
  compact?: boolean | undefined;
}) {
  const review = useMarketingReview();
  const uid = createUniqueId();
  const paneId = `coding:${props.botId}:${props.block?.id ?? "workspace"}`;
  let trigger!: HTMLButtonElement;
  let disposed = false;
  let loadGeneration = 0;
  let detailGeneration = 0;
  let detailPending: string | undefined;
  const [workspace, setWorkspace] = createSignal<CodingWorkspace>();
  const [loadError, setLoadError] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [loading, setLoading] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [selectedId, setSelectedId] = createSignal(props.block?.taskId);
  const [cached, setCached] = createSignal<CodingTask>();
  const [detailError, setDetailError] = createSignal(false);
  const [tab, setTab] = createSignal<ReviewTab>("overview");
  const [filePath, setFilePath] = createSignal<string>();
  const [bodyLimit, setBodyLimit] = createSignal(12_000);
  const [editing, setEditing] = createSignal(false);
  const [connecting, setConnecting] = createSignal(false);
  const [repositories, setRepositories] = createSignal<RepositoryChoice[]>([]);
  const [repoLoading, setRepoLoading] = createSignal(false);
  const [repositoryKey, setRepositoryKey] = createSignal("");
  const [branch, setBranch] = createSignal("");
  const [directory, setDirectory] = createSignal("");
  const [paths, setPaths] = createSignal("");
  const [commands, setCommands] = createSignal("");
  const [duration, setDuration] = createSignal(15);
  const [steps, setSteps] = createSignal(30);
  const [autopilot, setAutopilot] = createSignal(false);
  const [autoDraftPr, setAutoDraftPr] = createSignal(false);
  const [dailyCap, setDailyCap] = createSignal(2);
  const [modes, setModes] = createSignal<CodingMode[]>([...MODES]);
  const [answers, setAnswers] = createSignal<string[][]>([]);
  const [answerText, setAnswerText] = createSignal<string[]>([]);
  const openHere = () => review?.activeId() === paneId;
  const config = () => workspace()?.config;
  const task = createMemo(() => {
    const selected = selectedId();
    return selected
      ? (workspace()?.tasks.find((item) => item.id === selected) ??
          (cached()?.id === selected ? summarize(cached()!) : undefined))
      : workspace()?.tasks[0];
  });
  const taskKey = () => (task() ? `${task()!.id}:${task()!.version}` : undefined);
  const detail = createMemo(() => {
    const value = cached();
    return value && `${value.id}:${value.version}` === taskKey() ? value : undefined;
  });
  const selectedFile = () =>
    detail()?.result?.files.find((file) => file.path === filePath()) ?? detail()?.result?.files[0];
  const blocked = () => busy() || loadError() || props.disabled === true;
  const canStop = () => active(task()) || task()?.state === "needs_setup";
  const status = () => {
    const current = task();
    if (!current)
      return loadError() ? "Couldn’t load task" : loading() ? "Loading…" : "Repository work";
    if (current.delivery.status === "delivering") return "Creating pull request";
    if (current.delivery.status === "delivered") return "Pull request open";
    if (current.delivery.status === "awaiting_approval") return "Ready for review";
    return STATUS[current.state];
  };
  const acceptTask = (value: CodingTask) => {
    setCached(value);
    setWorkspace((current) =>
      current
        ? {
            ...current,
            tasks: current.tasks.some((item) => item.id === value.id)
              ? current.tasks.map((item) => (item.id === value.id ? summarize(value) : item))
              : [summarize(value), ...current.tasks],
          }
        : current,
    );
  };
  const reload = async () => {
    const generation = ++loadGeneration;
    setLoading(true);
    try {
      const result = await rpc.coding.get({ botId: props.botId });
      // A chat can retain a task long after it leaves the recent-work listing.
      const selected = selectedId();
      const older =
        selected && !result.tasks.some((item) => item.id === selected)
          ? await rpc.coding.task({ botId: props.botId, taskId: selected })
          : undefined;
      if (!disposed && generation === loadGeneration) {
        setWorkspace(result);
        if (older) acceptTask(older.task);
        setLoadError(false);
      }
    } catch {
      if (!disposed && generation === loadGeneration) setLoadError(true);
    } finally {
      if (!disposed && generation === loadGeneration) setLoading(false);
    }
  };
  const readDetail = async () => {
    const current = task();
    const key = taskKey();
    if (!openHere() || !current || !key || detail() || detailPending === key) return;
    const generation = ++detailGeneration;
    detailPending = key;
    setDetailError(false);
    try {
      const result = await rpc.coding.task({ botId: props.botId, taskId: current.id });
      if (disposed || generation !== detailGeneration || taskKey() !== key) return;
      if (result.task.id !== current.id || result.task.version < current.version)
        throw new Error("Stale task");
      acceptTask(result.task);
    } catch {
      if (!disposed && generation === detailGeneration) setDetailError(true);
    } finally {
      if (generation === detailGeneration) detailPending = undefined;
    }
  };
  createEffect(
    on(
      () => (openHere() && !editing() && !connecting() ? taskKey() : undefined),
      (key) => {
        if (key) void readDetail();
      },
    ),
  );
  createEffect(
    on(
      () => detail()?.pendingInput?.id,
      () => {
        setAnswers([]);
        setAnswerText([]);
      },
    ),
  );
  createEffect(
    on(
      () => `${task()?.id}:${selectedFile()?.path}`,
      () => setBodyLimit(12_000),
    ),
  );
  createEffect(
    on(
      () => props.block?.taskId,
      (id) => {
        setSelectedId(id);
        if (!props.compact) void reload();
      },
    ),
  );
  createEffect(() => {
    // Settled cards do not poll. Only active work or an open pane needs updates.
    const running = active(task()) || task()?.delivery.status === "delivering";
    if (!running && !openHere()) return;
    const timer = window.setInterval(
      () => {
        if (document.visibilityState !== "hidden" && !loading() && !busy() && !connecting())
          void reload();
      },
      running ? 2_500 : 10_000,
    );
    onCleanup(() => window.clearInterval(timer));
  });
  createEventListener(window, "focus", () => {
    if ((openHere() || active(task())) && !connecting() && !busy()) void reload();
  });
  onCleanup(() => {
    disposed = true;
    loadGeneration++;
    detailGeneration++;
    review?.close(paneId);
  });

  const mutate = async (work: () => Promise<{ task: CodingTask }>) => {
    if (blocked()) return;
    loadGeneration++;
    setLoading(false);
    detailGeneration++;
    detailPending = undefined;
    setBusy(true);
    setError(undefined);
    try {
      const result = await work();
      if (!disposed) acceptTask(result.task);
    } catch (cause) {
      if (!disposed) {
        setError(failure(cause));
        await reload();
      }
    } finally {
      if (!disposed) setBusy(false);
    }
  };
  const readRepositories = async () => {
    setRepoLoading(true);
    try {
      const listing = await rpc.connections.list({ botId: props.botId });
      const results = await Promise.all(
        listing.connections
          .filter(
            (connection) => connection.provider === "github" && connection.status === "connected",
          )
          .map(async (connection) => {
            const result = await rpc.coding.repositories({
              botId: props.botId,
              connectionId: connection.id,
              mode: task()?.mode ?? "fix",
            });
            return result.repositories.map((repository) => ({
              ...repository,
              connectionId: connection.id,
            }));
          }),
      );
      if (!disposed) setRepositories(results.flat());
    } catch {
      if (!disposed) setError("Couldn’t load repositories. Check the GitHub connection.");
    } finally {
      if (!disposed) setRepoLoading(false);
    }
  };
  const editConfiguration = () => {
    const current = config();
    setRepositoryKey(current ? `${current.connectionId}:${current.repoId}` : "");
    setBranch(current?.baseBranch ?? "");
    setDirectory(current?.workingDirectory ?? "");
    setPaths(current?.allowedPaths.join("\n") ?? "");
    setCommands(current?.verificationCommands.join("\n") ?? "");
    setDuration(current?.maxDurationMinutes ?? 15);
    setSteps(current?.maxSteps ?? 30);
    setAutopilot(current?.autopilot.enabled ?? false);
    setAutoDraftPr(current?.autopilot.autoDraftPr ?? false);
    setDailyCap(current?.autopilot.dailyRunCap ?? 2);
    setModes(current?.autopilot.modes ?? [...MODES]);
    setEditing(true);
    setError(undefined);
    void readRepositories();
  };
  const configure = async (event: SubmitEvent) => {
    event.preventDefault();
    if (blocked()) return;
    const selected = repositories().find(
      (repository) => `${repository.connectionId}:${repository.id}` === repositoryKey(),
    );
    if (!selected) {
      setError("Choose a repository.");
      return;
    }
    const parsed = CodingConfigureInputSchema.safeParse({
      botId: props.botId,
      connectionId: selected.connectionId,
      repoId: selected.id,
      baseBranch: branch().trim(),
      workingDirectory: directory().trim(),
      allowedPaths: paths()
        .split("\n")
        .map((value) => value.trim())
        .filter(Boolean),
      verificationCommands: commands()
        .split("\n")
        .map((value) => value.trim())
        .filter(Boolean),
      maxDurationMinutes: duration(),
      maxSteps: steps(),
      autopilot: {
        enabled: autopilot(),
        modes: modes(),
        autoDraftPr: autoDraftPr(),
        dailyRunCap: dailyCap(),
      },
      expectedVersion: config()?.version ?? null,
      ...(task()?.state === "needs_setup" ? { resumeTaskId: task()!.id } : {}),
    });
    if (!parsed.success) {
      setError("Check the branch, relative paths, and work limits.");
      return;
    }
    loadGeneration++;
    setLoading(false);
    setBusy(true);
    setError(undefined);
    try {
      const result = await rpc.coding.configure(parsed.data);
      if (!disposed) {
        setWorkspace(result);
        setEditing(false);
      }
    } catch (cause) {
      if (!disposed) setError(failure(cause));
    } finally {
      if (!disposed) setBusy(false);
    }
  };
  const respond = (response: Pick<CodingRespondInput, "decision" | "answers">) => {
    const current = detail();
    if (!current?.pendingInput) return;
    void mutate(() =>
      rpc.coding.respond({
        botId: props.botId,
        taskId: current.id,
        expectedVersion: current.version,
        inputId: current.pendingInput!.id,
        ...response,
      }),
    );
  };
  const cancel = () => {
    const current = task();
    if (current && canStop())
      void mutate(() =>
        rpc.coding.cancel({
          botId: props.botId,
          taskId: current.id,
          expectedVersion: current.version,
        }),
      );
  };
  const openPr = () => {
    const current = detail();
    if (!current?.result || current.delivery.status !== "awaiting_approval") return;
    void mutate(() =>
      rpc.coding.openPr({
        botId: props.botId,
        taskId: current.id,
        expectedVersion: current.version,
        patchDigest: current.result!.patchDigest,
      }),
    );
  };

  const setup = () => (
    <form class="coding-form" onSubmit={(event) => void configure(event)}>
      <h2>Choose a repository</h2>
      <p class="coding-muted">
        Your task continues in an isolated copy. Changes come back for review.
      </p>
      <label>
        Repository
        <select
          value={repositoryKey()}
          required
          disabled={busy() || repoLoading()}
          onChange={(event) => {
            setRepositoryKey(event.currentTarget.value);
            const selected = repositories().find(
              (item) => `${item.connectionId}:${item.id}` === event.currentTarget.value,
            );
            if (selected) setBranch(selected.defaultBranch);
          }}
        >
          <option value="">{repoLoading() ? "Loading repositories…" : "Choose repository"}</option>
          <For each={repositories()}>
            {(repository) => (
              <option value={`${repository.connectionId}:${repository.id}`}>
                {repository.fullName}
              </option>
            )}
          </For>
        </select>
      </label>
      <div class="coding-form-pair">
        <label>
          Base branch
          <input
            value={branch()}
            required
            maxlength={200}
            disabled={busy()}
            placeholder="main"
            onInput={(event) => setBranch(event.currentTarget.value)}
          />
        </label>
        <label>
          Working folder
          <input
            value={directory()}
            maxlength={500}
            disabled={busy()}
            placeholder="Repository root"
            onInput={(event) => setDirectory(event.currentTarget.value)}
          />
        </label>
      </div>
      <details>
        <summary>Scope and checks</summary>
        <div class="coding-form">
          <label>
            Allowed paths
            <textarea
              value={paths()}
              disabled={busy()}
              placeholder="One relative path per line · blank for repository"
              onInput={(event) => setPaths(event.currentTarget.value)}
            />
          </label>
          <label>
            Verification commands
            <textarea
              value={commands()}
              disabled={busy()}
              placeholder="One command per line"
              onInput={(event) => setCommands(event.currentTarget.value)}
            />
          </label>
          <p class="coding-muted">These commands run in the task’s isolated copy.</p>
          <div class="coding-form-pair">
            <label>
              Time limit (minutes)
              <input
                type="number"
                min={5}
                max={60}
                value={duration()}
                disabled={busy()}
                onInput={(event) => setDuration(event.currentTarget.valueAsNumber)}
              />
            </label>
            <label>
              Step limit
              <input
                type="number"
                min={1}
                max={100}
                value={steps()}
                disabled={busy()}
                onInput={(event) => setSteps(event.currentTarget.valueAsNumber)}
              />
            </label>
          </div>
        </div>
      </details>
      <details>
        <summary>Autopilot permissions</summary>
        <div class="coding-form">
          <label class="coding-option">
            <input
              type="checkbox"
              checked={autopilot()}
              disabled={busy()}
              onChange={(event) => setAutopilot(event.currentTarget.checked)}
            />
            <span>
              Allow scheduled coding<small>Applies to tasks your bot starts on a schedule.</small>
            </span>
          </label>
          <Show when={autopilot()}>
            <fieldset class="coding-question">
              <legend>Allowed work</legend>
              <For each={MODES}>
                {(mode) => (
                  <label class="coding-option">
                    <input
                      type="checkbox"
                      checked={modes().includes(mode)}
                      disabled={busy()}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setModes((current) =>
                          checked ? [...current, mode] : current.filter((value) => value !== mode),
                        );
                      }}
                    />
                    <span>
                      {mode === "fix"
                        ? "Fixes"
                        : mode === "implement"
                          ? "Implementation"
                          : mode === "review"
                            ? "Pull request reviews"
                            : mode === "investigate"
                              ? "Investigation"
                              : mode === "refactor"
                                ? "Refactoring"
                                : mode === "tests"
                                  ? "Tests"
                                  : "Documentation"}
                    </span>
                  </label>
                )}
              </For>
            </fieldset>
            <label>
              Runs per day
              <input
                type="number"
                min={1}
                max={10}
                value={dailyCap()}
                disabled={busy()}
                onInput={(event) => setDailyCap(event.currentTarget.valueAsNumber)}
              />
            </label>
            <label class="coding-option">
              <input
                type="checkbox"
                checked={autoDraftPr()}
                disabled={busy()}
                onChange={(event) => setAutoDraftPr(event.currentTarget.checked)}
              />
              <span>
                Open draft pull requests automatically
                <small>
                  Within this repository scope and daily limit. Nothing merges automatically.
                </small>
              </span>
            </label>
          </Show>
        </div>
      </details>
      <div class="coding-actions">
        <button class="btn" type="submit" disabled={blocked() || repoLoading() || !repositoryKey()}>
          {busy()
            ? "Saving…"
            : task()?.state === "needs_setup"
              ? "Use repository & continue"
              : "Save repository"}
        </button>
        <button
          class="btn quiet"
          type="button"
          disabled={busy() || !review?.connectionSetup()}
          onClick={() => setConnecting(true)}
        >
          Connect GitHub
        </button>
        <Show when={config()}>
          <button
            class="text-btn"
            type="button"
            disabled={busy()}
            onClick={() => setEditing(false)}
          >
            Cancel
          </button>
        </Show>
      </div>
    </form>
  );
  const pendingInput = () => (
    <Show when={detail()?.pendingInput}>
      {(input) => (
        <section class="coding-input" aria-label="Your input needed">
          <Show
            when={
              input().kind === "permission"
                ? (input() as Extract<CodingInput, { kind: "permission" }>)
                : undefined
            }
          >
            {(permission) => {
              return (
                <>
                  <h3>{permission()?.title}</h3>
                  <p class="coding-summary">{permission()?.detail}</p>
                  <div class="coding-actions">
                    <button
                      class="btn"
                      type="button"
                      disabled={blocked()}
                      onClick={() => respond({ decision: "once" })}
                    >
                      Allow once
                    </button>
                    <button
                      class="btn quiet"
                      type="button"
                      disabled={blocked()}
                      onClick={() => respond({ decision: "reject" })}
                    >
                      Decline
                    </button>
                  </div>
                </>
              );
            }}
          </Show>
          <Show
            when={
              input().kind === "question"
                ? (input() as Extract<CodingInput, { kind: "question" }>)
                : undefined
            }
          >
            {(questionInput) => {
              const questions = () => questionInput().questions;
              const submittedAnswers = () =>
                questions().map((_, index) => [
                  ...(answers()[index] ?? []),
                  ...(answerText()[index]?.trim() ? [answerText()[index]!.trim()] : []),
                ]);
              return (
                <form
                  class="coding-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (submittedAnswers().every((answer) => answer.length))
                      respond({ answers: submittedAnswers() });
                  }}
                >
                  <For each={questions()}>
                    {(question, index) => (
                      <fieldset class="coding-question">
                        <legend>{question.question}</legend>
                        <For each={question.options}>
                          {(option) => (
                            <label class="coding-option">
                              <input
                                type={question.multiple ? "checkbox" : "radio"}
                                name={`${uid}-question-${index()}`}
                                aria-label={option.label}
                                aria-description={option.description || undefined}
                                checked={answers()[index()]?.includes(option.label) ?? false}
                                disabled={blocked()}
                                onChange={(event) => {
                                  const checked = event.currentTarget.checked;
                                  setAnswers((current) => {
                                    const next = [...current];
                                    const selected = current[index()] ?? [];
                                    next[index()] = question.multiple
                                      ? checked
                                        ? [...selected, option.label]
                                        : selected.filter((value) => value !== option.label)
                                      : [option.label];
                                    return next;
                                  });
                                  if (!question.multiple)
                                    setAnswerText((current) => {
                                      const next = [...current];
                                      next[index()] = "";
                                      return next;
                                    });
                                }}
                              />
                              <span>
                                {option.label}
                                <Show when={option.description}>
                                  <small>{option.description}</small>
                                </Show>
                              </span>
                            </label>
                          )}
                        </For>
                        <label>
                          Your answer
                          <input
                            value={answerText()[index()] ?? ""}
                            maxlength={2000}
                            disabled={blocked()}
                            onInput={(event) => {
                              const value = event.currentTarget.value;
                              setAnswerText((current) => {
                                const next = [...current];
                                next[index()] = value;
                                return next;
                              });
                              if (!question.multiple && value)
                                setAnswers((current) => {
                                  const next = [...current];
                                  next[index()] = [];
                                  return next;
                                });
                            }}
                          />
                        </label>
                      </fieldset>
                    )}
                  </For>
                  <button
                    class="btn"
                    type="submit"
                    disabled={blocked() || !submittedAnswers().every((answer) => answer.length)}
                  >
                    Continue
                  </button>
                </form>
              );
            }}
          </Show>
        </section>
      )}
    </Show>
  );
  const results = () => (
    <>
      <div class="coding-tabs" role="tablist" aria-label="Coding task review">
        <For each={TABS}>
          {(name) => (
            <button
              type="button"
              role="tab"
              id={`${uid}-${name}`}
              aria-controls={`${uid}-panel`}
              aria-selected={tab() === name}
              tabindex={tab() === name ? 0 : -1}
              onClick={() => setTab(name)}
              onKeyDown={(event) => {
                const current = TABS.indexOf(name);
                const next =
                  event.key === "ArrowRight"
                    ? (current + 1) % TABS.length
                    : event.key === "ArrowLeft"
                      ? (current + TABS.length - 1) % TABS.length
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? TABS.length - 1
                          : undefined;
                if (next === undefined) return;
                event.preventDefault();
                setTab(TABS[next]!);
                event.currentTarget.parentElement
                  ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                  [next]?.focus();
              }}
            >
              {name[0]!.toUpperCase()}
              {name.slice(1)}
              {name === "files" && task()?.result?.fileCount
                ? ` · ${task()!.result!.fileCount}`
                : name === "findings" && task()?.result?.findingCount
                  ? ` · ${task()!.result!.findingCount}`
                  : ""}
            </button>
          )}
        </For>
      </div>
      <div
        class="coding-tab-content"
        id={`${uid}-panel`}
        role="tabpanel"
        aria-labelledby={`${uid}-${tab()}`}
        tabindex={0}
      >
        <Show when={tab() === "overview"}>
          <p class="coding-summary">
            {task()?.result?.summary || task()?.progress || "Waiting for the task to start."}
          </p>
          <Show when={detail()?.result?.limitations.length}>
            <ul class="coding-limitations coding-muted">
              <For each={detail()?.result?.limitations}>
                {(limitation) => <li>{limitation}</li>}
              </For>
            </ul>
          </Show>
          <Show when={task()?.result && !task()?.result?.fileCount}>
            <p class="coding-muted coding-outcome">No files changed.</p>
          </Show>
          <Show when={task()?.review}>
            <p class="coding-muted coding-outcome">
              Review of pull request #{task()!.review!.number} ·{" "}
              {task()!.review!.headSha.slice(0, 8)}
            </p>
          </Show>
        </Show>
        <Show when={tab() !== "overview" && !detail()}>
          <p class="coding-muted" role="status">
            {detailError() ? "Couldn’t load task details." : "Loading task details…"}
          </p>
        </Show>
        <Show when={tab() === "findings" && detail()}>
          <Show
            when={detail()?.result?.findings.length}
            fallback={
              <p class="coding-muted">
                {detail()?.result
                  ? "No findings reported."
                  : "Findings appear when the review finishes."}
              </p>
            }
          >
            <ul class="coding-list">
              <For each={detail()?.result?.findings}>
                {(finding) => (
                  <li>
                    <div class="coding-section-heading">
                      <h4>{finding.title}</h4>
                      <span class="coding-muted">{finding.severity}</span>
                    </div>
                    <Show
                      when={findingHref(detail(), finding)}
                      fallback={
                        <code class="coding-file-path coding-muted">
                          {finding.path}:{finding.line}
                        </code>
                      }
                    >
                      {(href) => (
                        <a
                          class="coding-file-path coding-source-link"
                          href={href()}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {finding.path}:{finding.line} ↗
                        </a>
                      )}
                    </Show>
                    <span class="coding-muted">
                      {finding.side === "base" ? "Base revision" : "Proposed revision"}
                    </span>
                    <p class="coding-summary">{finding.body}</p>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Show>
        <Show when={tab() === "files" && detail()}>
          <Show
            when={detail()?.result?.files.length}
            fallback={
              <p class="coding-muted">
                {detail()?.result ? "No files changed." : "Changes appear when the task finishes."}
              </p>
            }
          >
            <label class="coding-file-picker">
              Changed file
              <select
                value={selectedFile()?.path ?? ""}
                onChange={(event) => setFilePath(event.currentTarget.value)}
              >
                <For each={detail()?.result?.files}>
                  {(file) => (
                    <option value={file.path}>
                      {file.path}
                      {file.before === null ? " · Added" : file.after === null ? " · Deleted" : ""}
                    </option>
                  )}
                </For>
              </select>
            </label>
            <Show when={selectedFile()}>
              {(file) => (
                <>
                  <div class="coding-file-versions">
                    <h4>Before</h4>
                    <Show
                      when={file().before !== null}
                      fallback={<p class="coding-muted">New file</p>}
                    >
                      <pre class="coding-diff">
                        <code>{file().before?.slice(0, bodyLimit())}</code>
                      </pre>
                    </Show>
                  </div>
                  <div class="coding-file-versions">
                    <h4>After</h4>
                    <Show
                      when={file().after !== null}
                      fallback={<p class="coding-muted">File removed</p>}
                    >
                      <pre class="coding-diff">
                        <code>{file().after?.slice(0, bodyLimit())}</code>
                      </pre>
                    </Show>
                  </div>
                  <Show
                    when={
                      Math.max(file().before?.length ?? 0, file().after?.length ?? 0) > bodyLimit()
                    }
                  >
                    <button
                      class="text-btn"
                      type="button"
                      onClick={() => setBodyLimit((limit) => limit + 24_000)}
                    >
                      Show more of this file
                    </button>
                  </Show>
                </>
              )}
            </Show>
          </Show>
        </Show>
        <Show when={tab() === "checks" && detail()}>
          <Show
            when={detail()?.result?.checks.length}
            fallback={<p class="coding-muted">No verification checks recorded.</p>}
          >
            <ul class="coding-list">
              <For each={detail()?.result?.checks}>
                {(check) => (
                  <li>
                    <div class="coding-section-heading">
                      <code>{check.command || check.id}</code>
                      <span
                        class="coding-check-status"
                        data-failed={
                          check.status === "failed" || check.status === "timed_out" || undefined
                        }
                      >
                        {CHECK[check.status]}
                      </span>
                    </div>
                    <Show when={check.output}>
                      <details class="coding-file">
                        <summary class="coding-muted">Check output</summary>
                        <pre class="coding-diff">{check.output}</pre>
                      </details>
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Show>
      </div>
    </>
  );
  const content = () => (
    <section class="coding-workspace" aria-label="Coding workspace">
      <Show
        when={connecting() && review?.connectionSetup()}
        fallback={
          <>
            <div class="coding-content">
              <Show when={loadError()}>
                <div class="coding-error" role="alert">
                  <p>Couldn’t refresh this task.</p>
                  <button
                    class="text-btn"
                    type="button"
                    disabled={loading()}
                    onClick={() => void reload()}
                  >
                    Refresh
                  </button>
                </div>
              </Show>
              <Show when={error()}>
                {(message) => (
                  <p class="coding-error" role="alert">
                    {message()}
                  </p>
                )}
              </Show>
              <Show
                when={workspace()}
                fallback={
                  <p class="coding-muted" role="status">
                    Loading repository work…
                  </p>
                }
              >
                <Show
                  when={editing()}
                  fallback={
                    <>
                      <Show
                        when={task()}
                        fallback={
                          <div class="coding-empty">
                            <h2>Repository work</h2>
                            <p class="coding-muted">
                              Ask your bot to review a pull request, investigate a problem, or make
                              a change.
                            </p>
                            <button
                              class="btn quiet"
                              type="button"
                              disabled={blocked()}
                              onClick={editConfiguration}
                            >
                              {config() ? "Repository settings" : "Choose repository"}
                            </button>
                          </div>
                        }
                      >
                        {(current) => (
                          <>
                            <header class="coding-head">
                              <div class="coding-section-heading">
                                <span
                                  class="coding-muted coding-status"
                                  data-running={active(current()) || undefined}
                                >
                                  {status()}
                                </span>
                                <button
                                  class="text-btn"
                                  type="button"
                                  disabled={loading() || busy()}
                                  onClick={() => void reload()}
                                >
                                  Refresh
                                </button>
                              </div>
                              <h2>{current().title}</h2>
                              <div class="coding-facts coding-muted">
                                <Show when={current().repository}>
                                  {(repo) => <span>{repo().fullName}</span>}
                                </Show>
                                <Show when={current().sourceSha}>
                                  {(sha) => <code>{sha().slice(0, 8)}</code>}
                                </Show>
                              </div>
                            </header>
                            <Show when={current().error}>
                              {(reason) => (
                                <p class="coding-error" role="status">
                                  {ERROR[reason()]}
                                </p>
                              )}
                            </Show>
                            <Show
                              when={current().state === "needs_setup"}
                              fallback={
                                <>
                                  {pendingInput()}
                                  {results()}
                                </>
                              }
                            >
                              <div class="coding-empty">
                                <p>Connect GitHub and choose the repository for this task.</p>
                                <button
                                  class="btn"
                                  type="button"
                                  disabled={blocked()}
                                  onClick={editConfiguration}
                                >
                                  Choose repository
                                </button>
                              </div>
                            </Show>
                            <Show when={detailError()}>
                              <div class="coding-error" role="alert">
                                <p>Couldn’t load the full task.</p>
                                <button
                                  class="text-btn"
                                  type="button"
                                  onClick={() => void readDetail()}
                                >
                                  Retry details
                                </button>
                              </div>
                            </Show>
                          </>
                        )}
                      </Show>
                      <Show when={workspace()?.runtimeAvailable === false}>
                        <p class="coding-muted coding-outcome">
                          The coding engine is not configured on this server.
                        </p>
                      </Show>
                      <Show when={!props.block && (workspace()?.tasks.length ?? 0) > 1}>
                        <label class="coding-history">
                          Recent tasks
                          <select
                            value={task()?.id ?? ""}
                            onChange={(event) => {
                              setSelectedId(event.currentTarget.value);
                              setTab("overview");
                            }}
                          >
                            <For each={workspace()?.tasks}>
                              {(item) => (
                                <option value={item.id}>
                                  {item.title} · {STATUS[item.state]}
                                </option>
                              )}
                            </For>
                          </select>
                        </label>
                      </Show>
                    </>
                  }
                >
                  {setup()}
                </Show>
              </Show>
            </div>
            <Show when={!editing() && task()}>
              <footer class="coding-footer">
                <Show
                  when={
                    task()?.delivery.status === "awaiting_approval" && task()?.state === "ready"
                  }
                >
                  <button
                    class="btn"
                    type="button"
                    disabled={blocked() || !detail()?.result}
                    onClick={openPr}
                  >
                    {busy() ? "Creating…" : "Create draft pull request"}
                  </button>
                </Show>
                <Show when={pullRequestHref(task()?.delivery.pullRequest?.url)}>
                  {(url) => (
                    <a class="btn quiet" href={url()} target="_blank" rel="noopener noreferrer">
                      View pull request ↗
                    </a>
                  )}
                </Show>
                <Show when={canStop()}>
                  <button class="btn quiet" type="button" disabled={blocked()} onClick={cancel}>
                    {busy() ? "Stopping…" : "Stop task"}
                  </button>
                </Show>
                <Show
                  when={
                    task()?.state === "ready" && task()?.delivery.status === "awaiting_approval"
                  }
                >
                  <p class="coding-muted">
                    A draft pull request opens for review. Nothing merges automatically.
                  </p>
                </Show>
                <Show when={!active(task())}>
                  <button
                    class="text-btn"
                    type="button"
                    disabled={blocked()}
                    onClick={editConfiguration}
                  >
                    Repository settings
                  </button>
                </Show>
              </footer>
            </Show>
          </>
        }
      >
        {(connection) => (
          <ConnectionsView
            bot={connection().bot}
            providers={connection().providers}
            provider="github"
            onReturn={() => {
              setConnecting(false);
              void readRepositories();
              void reload();
            }}
          />
        )}
      </Show>
    </section>
  );
  const open = () => {
    setTab("overview");
    setConnecting(false);
    setEditing(false);
    setError(undefined);
    if (!loading() && !busy()) void reload();
    review?.open({
      id: paneId,
      title: "Repository work",
      eyebrow: "Coding",
      closeLabel: "Close repository work",
      trigger,
      content,
      size: "document",
    });
  };
  return (
    <Show
      when={props.compact}
      fallback={
        <section class="coding-card">
          <button
            ref={trigger}
            class="coding-card-open"
            type="button"
            disabled={!review}
            aria-expanded={openHere()}
            onClick={open}
          >
            <span class="coding-icon">
              <AppGlyph appId="github" />
            </span>
            <span class="coding-card-copy">
              <span class="coding-card-title">{task()?.title ?? "Repository work"}</span>
              <span
                class="coding-card-meta coding-status"
                role="status"
                data-running={active(task()) || undefined}
              >
                {status()}
                {task()?.repository ? ` · ${task()!.repository!.fullName}` : ""}
              </span>
            </span>
            <span class="coding-card-arrow" aria-hidden="true">
              ↗
            </span>
          </button>
        </section>
      }
    >
      <button
        ref={trigger}
        class="text-btn coding-entry"
        type="button"
        disabled={!review}
        aria-expanded={openHere()}
        onClick={open}
      >
        Repository work <span aria-hidden="true">↗</span>
      </button>
    </Show>
  );
}
