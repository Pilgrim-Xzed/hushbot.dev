import type { SeoBlock, SeoChange, SeoCheck, SeoWorkspace } from "@hush/contracts";
import { SeoBindInputSchema } from "@hush/contracts";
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
import { formatNextRun, recurrenceLabel } from "./lib/schedule-format";
import { createEventListener } from "./lib/solid";
import { useMarketingReview } from "./MarketingReview";
import "./seo-workflow.css";

type RepositoryChoice = {
  connectionId: string;
  id: string;
  fullName: string;
  defaultBranch: string;
};
type ReviewTab = "preview" | "files" | "diff" | "checks";
const TABS: readonly ReviewTab[] = ["preview", "files", "diff", "checks"];
const STATUS: Record<SeoChange["status"], string> = {
  prepared: "Prepared",
  pr_open: "PR open",
  merged: "Merged",
  deployed: "Deployed",
  verified: "Verified live",
  stale: "Needs a fresh review",
  blocked: "Needs attention",
};
const CHECK: Record<SeoCheck["status"], string> = {
  passed: "Passed",
  failed: "Failed",
  pending: "Pending",
  not_run: "Not run",
};
const STEPS = ["prepared", "pr_open", "merged", "deployed", "verified"] as const;
const BLOCKED = {
  connection: "Reconnect GitHub to continue.",
  checks: "Resolve the failed checks before continuing.",
  closed: "This pull request was closed without merging.",
  policy: "These changes need a new review.",
  provider: "GitHub couldn’t confirm this change. Try checking again.",
  quota: "This week’s pull request limit is reached.",
  paused: "SEO autopilot is paused.",
} as const;

function failure(error: unknown): string {
  if (error instanceof ORPCError) {
    if (error.code === "CONFLICT") return "This work changed. Reload it before continuing.";
    if (error.code === "BAD_REQUEST") return "Check the repository and website details.";
    if (error.code === "PROVIDER_UNAVAILABLE" || error.code === "SERVICE_UNAVAILABLE")
      return "GitHub is not available on this server.";
  }
  return "Couldn’t confirm the change. Reload and try again.";
}

/** Only provider-reported HTTPS links can leave the review. */
function externalHref(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** A bounded, exact before/after hunk: unchanged leading and trailing lines collapse. */
export function seoDiff(
  before: string | null,
  after: string,
): { kind: "same" | "removed" | "added"; text: string }[] {
  const previous = before === null ? [] : before.split("\n");
  const next = after.split("\n");
  let prefix = 0;
  while (prefix < previous.length && prefix < next.length && previous[prefix] === next[prefix])
    prefix++;
  let suffix = 0;
  while (
    suffix < previous.length - prefix &&
    suffix < next.length - prefix &&
    previous[previous.length - suffix - 1] === next[next.length - suffix - 1]
  )
    suffix++;
  return [
    ...next.slice(Math.max(0, prefix - 3), prefix).map((text) => ({ kind: "same" as const, text })),
    ...previous
      .slice(prefix, previous.length - suffix)
      .map((text) => ({ kind: "removed" as const, text })),
    ...next.slice(prefix, next.length - suffix).map((text) => ({ kind: "added" as const, text })),
    ...next
      .slice(next.length - suffix, next.length - suffix + 3)
      .map((text) => ({ kind: "same" as const, text })),
  ];
}

/** A chat card and a persistent entry share one server-backed repository review. */
export function SeoWorkflow(props: {
  botId: string;
  block?: SeoBlock | undefined;
  epoch?: number | undefined;
  disabled?: boolean | undefined;
}) {
  const review = useMarketingReview();
  const tabId = createUniqueId();
  const id = `seo:${props.botId}:${props.block?.id ?? "workspace"}`;
  let trigger!: HTMLButtonElement;
  let disposed = false;
  let generation = 0;
  let detailGeneration = 0;
  let pendingDetailKey: string | undefined;
  let prepareNonce: string | undefined;
  const [workspace, setWorkspace] = createSignal<SeoWorkspace>();
  const [cachedDetail, setCachedDetail] = createSignal<SeoChange>();
  const [detailLoading, setDetailLoading] = createSignal(false);
  const [detailError, setDetailError] = createSignal<string>();
  const [loading, setLoading] = createSignal(false);
  const [loadFailed, setLoadFailed] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  const [tab, setTab] = createSignal<ReviewTab>("preview");
  const [selectedId, setSelectedId] = createSignal(props.block?.changeId);
  const [filePath, setFilePath] = createSignal<string>();
  const [diffLimit, setDiffLimit] = createSignal(400);
  const [editingBinding, setEditingBinding] = createSignal(false);
  const [connecting, setConnecting] = createSignal(false);
  const [repositories, setRepositories] = createSignal<RepositoryChoice[]>([]);
  const [repositoriesLoading, setRepositoriesLoading] = createSignal(false);
  const [repositoryKey, setRepositoryKey] = createSignal("");
  const [baseBranch, setBaseBranch] = createSignal("");
  const [siteRoot, setSiteRoot] = createSignal("");
  const [siteUrl, setSiteUrl] = createSignal("");
  const [weeklyCap, setWeeklyCap] = createSignal(2);
  const [showAutopilot, setShowAutopilot] = createSignal(false);
  const binding = () => workspace()?.binding;
  const cadence = () => {
    const state = workspace();
    if (!state) return "";
    const schedule = state.schedule ?? {
      days: ["mon" as const],
      time: "09:00",
      timeZone: state.defaultTimeZone,
    };
    return `${recurrenceLabel(schedule)} · ${schedule.timeZone}`;
  };
  const nextRun = () => {
    const schedule = workspace()?.schedule;
    return schedule?.nextRunAt && schedule.enabled && !workspace()?.autopilotPaused
      ? formatNextRun(new Date(schedule.nextRunAt), {
          timeZone: schedule.timeZone,
          now: new Date(),
        })
      : null;
  };
  const change = createMemo(() => {
    const requested = selectedId();
    return requested
      ? workspace()?.changes.find((item) => item.id === requested)
      : workspace()?.changes[0];
  });
  const changeKey = () => {
    const current = change();
    return current ? `${current.id}:${current.version}` : undefined;
  };
  const detail = createMemo(() => {
    const cached = cachedDetail();
    return cached && `${cached.id}:${cached.version}` === changeKey() ? cached : undefined;
  });
  const file = () => detail()?.files.find((item) => item.path === filePath()) ?? detail()?.files[0];
  const diff = createMemo(() => {
    const item = file();
    return item ? seoDiff(item.before, item.after) : [];
  });
  createEffect(
    on(
      () => `${change()?.id ?? ""}:${file()?.path ?? ""}`,
      () => setDiffLimit(400),
    ),
  );
  const connectionSetup = () => review?.connectionSetup();
  const openHere = () => review?.activeId() === id;
  const readDetail = async () => {
    const current = change();
    const key = changeKey();
    if (!openHere() || !current || !key) return;
    if (detail()) {
      setDetailError(undefined);
      return;
    }
    if (pendingDetailKey === key) return;
    const request = ++detailGeneration;
    pendingDetailKey = key;
    setDetailLoading(true);
    setDetailError(undefined);
    try {
      const result = await rpc.seo.change({ botId: props.botId, changeId: current.id });
      if (disposed || request !== detailGeneration || changeKey() !== key) return;
      if (result.change.id !== current.id || result.change.version < current.version)
        throw new Error("Outdated review");
      setCachedDetail(result.change);
      // A newer detail can race the summary read. Retain metadata only in the list.
      if (result.change.version > current.version) {
        const summary = {
          ...result.change,
          files: result.change.files.map(({ path }) => ({ path })),
        };
        setWorkspace((state) =>
          state
            ? {
                ...state,
                changes: state.changes.map((item) => (item.id === summary.id ? summary : item)),
              }
            : state,
        );
      }
    } catch {
      if (!disposed && request === detailGeneration && changeKey() === key)
        setDetailError("Couldn’t load file changes. Try again.");
    } finally {
      if (!disposed && request === detailGeneration) {
        pendingDetailKey = undefined;
        setDetailLoading(false);
      }
    }
  };
  createEffect(
    on(
      () =>
        openHere() && !loading() && !loadFailed() && !connecting() && !editingBinding()
          ? changeKey()
          : undefined,
      (key) => {
        if (key) void readDetail();
      },
    ),
  );
  const reload = async () => {
    const current = ++generation;
    setLoading(true);
    try {
      const result = await rpc.seo.get({ botId: props.botId });
      if (!disposed && current === generation) {
        setWorkspace(result);
        setLoadFailed(false);
        setError(undefined);
      }
    } catch (cause) {
      if (!disposed && current === generation) {
        setError(failure(cause));
        setLoadFailed(true);
      }
    } finally {
      if (!disposed && current === generation) setLoading(false);
    }
  };
  const readRepositories = async () => {
    setRepositoriesLoading(true);
    try {
      const listing = await rpc.connections.list({ botId: props.botId });
      const connected = listing.connections.filter(
        (item) => item.provider === "github" && item.status === "connected",
      );
      const results = await Promise.all(
        connected.map(async (item) => {
          const result = await rpc.seo.repositories({ botId: props.botId, connectionId: item.id });
          return result.repositories.map((repo) => ({ ...repo, connectionId: item.id }));
        }),
      );
      if (!disposed) setRepositories(results.flat());
    } catch {
      if (!disposed) setError("Couldn’t load repositories. Check the GitHub connection.");
    } finally {
      if (!disposed) setRepositoriesLoading(false);
    }
  };
  const editBinding = () => {
    const current = binding();
    setRepositoryKey(current ? `${current.connectionId}:${current.repoId}` : "");
    setBaseBranch(current?.baseBranch ?? "");
    setSiteRoot(current?.siteRoot ?? "");
    setSiteUrl(current?.siteUrl ?? review?.identity().siteUrl ?? "");
    setEditingBinding(true);
    void readRepositories();
  };
  const mutate = async (work: () => Promise<unknown>) => {
    if (busy()) return;
    setBusy(true);
    setError(undefined);
    try {
      await work();
      if (!disposed) await reload();
    } catch (cause) {
      if (!disposed) setError(failure(cause));
    } finally {
      if (!disposed) setBusy(false);
    }
  };
  const bind = async (event: SubmitEvent) => {
    event.preventDefault();
    const repository = repositories().find(
      (item) => `${item.connectionId}:${item.id}` === repositoryKey(),
    );
    if (!repository) {
      setError("Choose the repository for this product.");
      return;
    }
    const parsed = SeoBindInputSchema.safeParse({
      botId: props.botId,
      connectionId: repository.connectionId,
      repoId: repository.id,
      baseBranch: baseBranch().trim(),
      siteRoot: siteRoot().trim(),
      siteUrl: siteUrl().trim(),
      expectedVersion: binding()?.version ?? null,
    });
    if (!parsed.success) {
      setError("Check the branch, relative site folder, and public HTTPS website URL.");
      return;
    }
    await mutate(async () => {
      await rpc.seo.bindRepository({ ...parsed.data, expectedVersion: binding()?.version ?? null });
      review?.refreshWorkCounts?.(props.botId);
      if (!disposed) setEditingBinding(false);
    });
  };
  const prepare = async () => {
    if (busy() || !binding() || !review?.requestSeo) return;
    setBusy(true);
    setError(undefined);
    try {
      prepareNonce ??= crypto.randomUUID();
      await review.requestSeo(props.botId, prepareNonce);
      prepareNonce = undefined;
      review.close(id);
    } catch {
      setError("The bot couldn’t start. Check the model and try again.");
    } finally {
      if (!disposed) setBusy(false);
    }
  };
  const configure = (enabled: boolean) => {
    const current = binding();
    if (!current) return;
    void mutate(async () => {
      await rpc.seo.configureAutopilot({
        botId: props.botId,
        enabled,
        weeklyPrCap: enabled ? weeklyCap() : current.autopilot.weeklyPrCap,
        expectedVersion: current.version,
      });
      review?.refreshWorkCounts?.(props.botId);
      if (!disposed) setShowAutopilot(false);
    });
  };
  const refresh = () => {
    const current = change();
    if (!current) return;
    void mutate(() => rpc.seo.refresh({ botId: props.botId, changeId: current.id }));
  };
  const createPr = () => {
    const current = change();
    if (current?.status !== "prepared" || !detail()) return;
    void mutate(() =>
      rpc.seo.openPr({
        botId: props.botId,
        changeId: current.id,
        expectedVersion: current.version,
      }),
    );
  };
  const readyToOpen = () =>
    change()?.status === "prepared" &&
    !change()?.approval &&
    !loadFailed() &&
    !change()?.checks.some((item) => item.status === "failed");

  const bindingForm = () => (
    <form class="seo-binding-form" onSubmit={(event) => void bind(event)}>
      <div class="seo-section-head">
        <h3>Product repository</h3>
        <AppGlyph appId="github" />
      </div>
      <p class="seo-muted">Select only the repository that serves this product.</p>
      <label>
        Repository
        <select
          value={repositoryKey()}
          disabled={busy() || repositoriesLoading()}
          required
          onChange={(event) => {
            setRepositoryKey(event.currentTarget.value);
            const repo = repositories().find(
              (item) => `${item.connectionId}:${item.id}` === event.currentTarget.value,
            );
            if (repo) setBaseBranch(repo.defaultBranch);
          }}
        >
          <option value="">
            {repositoriesLoading() ? "Loading repositories…" : "Choose repository"}
          </option>
          <For each={repositories()}>
            {(repo) => <option value={`${repo.connectionId}:${repo.id}`}>{repo.fullName}</option>}
          </For>
        </select>
      </label>
      <div class="seo-form-pair">
        <label>
          Base branch
          <input
            value={baseBranch()}
            required
            maxlength={200}
            disabled={busy()}
            onInput={(event) => setBaseBranch(event.currentTarget.value)}
            placeholder="main"
          />
        </label>
        <label>
          Site folder
          <input
            value={siteRoot()}
            maxlength={300}
            disabled={busy()}
            onInput={(event) => setSiteRoot(event.currentTarget.value)}
            placeholder="Repository root"
          />
        </label>
      </div>
      <label>
        Live website
        <input
          type="url"
          value={siteUrl()}
          required
          maxlength={2000}
          disabled={busy()}
          onInput={(event) => setSiteUrl(event.currentTarget.value)}
          placeholder="https://example.com"
        />
      </label>
      <div class="seo-actions">
        <button
          class="btn"
          type="submit"
          disabled={busy() || repositoriesLoading() || !repositoryKey()}
        >
          Use repository
        </button>
        <button
          class="btn quiet"
          type="button"
          disabled={busy() || !connectionSetup()}
          onClick={() => setConnecting(true)}
        >
          Connect GitHub
        </button>
        <Show when={binding()}>
          <button class="text-btn" type="button" onClick={() => setEditingBinding(false)}>
            Cancel
          </button>
        </Show>
      </div>
    </form>
  );
  const preview = () => (
    <Show when={change()}>
      {(current) => (
        <>
          <p class="seo-summary">{current().summary}</p>
          <Show when={current().expectations.length}>
            <section class="seo-preview">
              <h4>Expected on your site</h4>
              <For each={current().expectations}>
                {(expectation) => (
                  <div class="seo-expectation">
                    <span class="seo-muted">
                      {expectation.path} ·{" "}
                      {expectation.kind === "description" ? "Meta description" : expectation.kind}
                    </span>
                    <p>{expectation.value}</p>
                  </div>
                )}
              </For>
            </section>
          </Show>
          <div class="seo-preview-facts">
            <span>
              {current().files.length} {current().files.length === 1 ? "file" : "files"}
            </span>
            <span>
              {current().repository.fullName} · {current().repository.baseBranch}
            </span>
            <code>{current().sourceSha.slice(0, 8)}</code>
            <span>{current().risk === "routine" ? "Routine SEO fix" : "Requires review"}</span>
          </div>
          <Show when={current().status === "merged"}>
            <p class="seo-note">Merged into the repository. Deployment has not been confirmed.</p>
          </Show>
          <Show when={current().status === "deployed"}>
            <p class="seo-note">Deployment confirmed. The live-page checks still need to pass.</p>
          </Show>
          <Show when={current().status === "verified"}>
            <p class="seo-note">The expected changes were found on the live website.</p>
          </Show>
          <Show
            when={
              current().approval &&
              !current().pullRequest &&
              current().nextAttemptAt &&
              current().deliveryAttempts < 3
            }
          >
            <p class="seo-note">
              A pull request attempt is saved. Your bot will retry; no pull request has been
              confirmed yet.
            </p>
          </Show>
          <Show when={current().blockedReason}>
            {(reason) => (
              <p class="seo-note" role="status">
                {BLOCKED[reason()]}
              </p>
            )}
          </Show>
        </>
      )}
    </Show>
  );
  const changeReview = () => (
    <Show when={change()}>
      {(current) => (
        <section class="seo-change">
          <header class="seo-change-head">
            <div>
              <p class="seo-muted">{STATUS[current().status]}</p>
              <h3>{current().title}</h3>
            </div>
            <button type="button" class="text-btn" disabled={busy() || loading()} onClick={refresh}>
              Check status
            </button>
          </header>
          <ol class="seo-progress" aria-label="Change progress">
            <For each={STEPS}>
              {(step, index) => {
                const reached = () =>
                  STEPS.indexOf(current().status as (typeof STEPS)[number]) >= index();
                return (
                  <li
                    data-reached={reached() || undefined}
                    aria-current={current().status === step ? "step" : undefined}
                  >
                    <span class="seo-progress-indicator" aria-hidden="true">
                      {reached() ? "✓" : index() + 1}
                    </span>
                    {STATUS[step]}
                  </li>
                );
              }}
            </For>
          </ol>
          <div class="seo-tabs" role="tablist" aria-label="Change review">
            <For each={TABS}>
              {(name) => (
                <button
                  type="button"
                  role="tab"
                  id={`${tabId}-${name}`}
                  aria-controls={`${tabId}-panel`}
                  aria-selected={tab() === name}
                  tabindex={tab() === name ? 0 : -1}
                  onClick={() => setTab(name)}
                  onKeyDown={(event) => {
                    const index = TABS.indexOf(name);
                    const next =
                      event.key === "ArrowRight"
                        ? (index + 1) % TABS.length
                        : event.key === "ArrowLeft"
                          ? (index + TABS.length - 1) % TABS.length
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
                  {name[0]?.toUpperCase()}
                  {name.slice(1)}
                  {name === "files" ? ` · ${current().files.length}` : ""}
                </button>
              )}
            </For>
          </div>
          <Show when={detailError()}>
            {(message) => (
              <div class="seo-error" role="alert">
                <p>{message()}</p>
                <button
                  type="button"
                  class="text-btn"
                  disabled={detailLoading()}
                  onClick={() => void readDetail()}
                >
                  Retry file changes
                </button>
              </div>
            )}
          </Show>
          <div
            class="seo-tab-content"
            id={`${tabId}-panel`}
            role="tabpanel"
            aria-labelledby={`${tabId}-${tab()}`}
            tabindex={0}
          >
            <Show when={tab() === "preview"}>{preview()}</Show>
            <Show when={(tab() === "files" || tab() === "diff") && !detail() && !detailError()}>
              <p class="seo-muted" role="status">
                Loading file changes…
              </p>
            </Show>
            <Show when={tab() === "files"}>
              <Show when={detail()}>
                {(full) => (
                  <ul class="seo-files">
                    <For each={full().files}>
                      {(item) => (
                        <li>
                          <button
                            type="button"
                            onClick={() => {
                              setFilePath(item.path);
                              setTab("diff");
                            }}
                          >
                            <code>{item.path}</code>
                            <span>{item.before === null ? "New file" : "Modified"} ↗</span>
                          </button>
                        </li>
                      )}
                    </For>
                  </ul>
                )}
              </Show>
            </Show>
            <Show when={tab() === "diff" && detail()}>
              <label class="seo-file-select">
                File
                <select
                  value={file()?.path}
                  onChange={(event) => setFilePath(event.currentTarget.value)}
                >
                  <For each={current().files}>
                    {(item) => <option value={item.path}>{item.path}</option>}
                  </For>
                </select>
              </label>
              <section aria-label="File changes">
                <pre class="seo-diff">
                  <code>
                    <For each={diff().slice(0, diffLimit())}>
                      {(line) => (
                        <span class="seo-diff-line" data-kind={line.kind}>
                          {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}{" "}
                          {line.text}
                          {"\n"}
                        </span>
                      )}
                    </For>
                  </code>
                </pre>
              </section>
              <Show when={diff().length > diffLimit()}>
                <button
                  type="button"
                  class="text-btn seo-more-diff"
                  onClick={() => setDiffLimit((limit) => limit + 400)}
                >
                  Show more changes · {diff().length - diffLimit()} lines remaining
                </button>
              </Show>
            </Show>
            <Show when={tab() === "checks"}>
              <ul class="seo-checks">
                <For each={current().checks}>
                  {(check) => (
                    <li data-status={check.status}>
                      <span>{check.label}</span>
                      <span>{CHECK[check.status]}</span>
                    </li>
                  )}
                </For>
              </ul>
              <Show when={!current().checks.length}>
                <p class="seo-muted">No checks recorded.</p>
              </Show>
            </Show>
          </div>
          <footer class="seo-actions seo-review-actions">
            <Show when={readyToOpen()}>
              <button
                class="btn"
                type="button"
                disabled={busy() || loading() || !detail() || props.disabled}
                onClick={createPr}
              >
                {busy() ? "Saving…" : "Create pull request"}
              </button>
            </Show>
            <Show when={externalHref(current().pullRequest?.url)}>
              {(href) => (
                <a class="btn quiet" href={href()} target="_blank" rel="noopener noreferrer">
                  View pull request ↗
                </a>
              )}
            </Show>
            <Show when={externalHref(current().deploymentUrl)}>
              {(href) => (
                <a class="text-btn" href={href()} target="_blank" rel="noopener noreferrer">
                  View deployment ↗
                </a>
              )}
            </Show>
            <Show when={current().blockedReason === "connection" && connectionSetup()}>
              <button
                type="button"
                class="btn quiet"
                disabled={busy()}
                onClick={() => {
                  editBinding();
                  setConnecting(true);
                }}
              >
                Reconnect GitHub
              </button>
            </Show>
            <Show when={current().status === "stale" || current().status === "blocked"}>
              <button
                type="button"
                class="btn quiet"
                disabled={busy() || props.disabled || !review?.requestSeo}
                onClick={() => void prepare()}
              >
                Prepare a new review
              </button>
            </Show>
          </footer>
        </section>
      )}
    </Show>
  );
  const content = () => (
    <div class="seo-workspace" aria-busy={busy() || loading()}>
      <Show
        when={connecting() && connectionSetup()}
        fallback={
          <>
            <Show when={error()}>
              {(message) => (
                <div class="seo-error" role="alert">
                  <p>{message()}</p>
                  <button
                    class="text-btn"
                    type="button"
                    disabled={busy()}
                    onClick={() => void reload()}
                  >
                    Reload
                  </button>
                </div>
              )}
            </Show>
            <Show
              when={workspace()}
              fallback={
                <p class="seo-muted" role="status">
                  {loading() ? "Loading repository work…" : "Repository work is unavailable."}
                </p>
              }
            >
              <Show when={binding() && !editingBinding()} fallback={bindingForm()}>
                <section class="seo-binding">
                  <div class="seo-binding-icon">
                    <AppGlyph appId="github" />
                  </div>
                  <div>
                    <strong>{binding()?.fullName}</strong>
                    <p>
                      {binding()?.baseBranch} · {binding()?.siteRoot || "Repository root"}
                    </p>
                    <p>{binding()?.siteUrl}</p>
                  </div>
                  <button type="button" class="text-btn" disabled={busy()} onClick={editBinding}>
                    Change
                  </button>
                </section>
                <Show when={workspace()!.changes.length > 1}>
                  <label class="seo-history">
                    Review
                    <select
                      value={change()?.id ?? ""}
                      onChange={(event) => {
                        setSelectedId(event.currentTarget.value);
                        setTab("preview");
                        setFilePath(undefined);
                      }}
                    >
                      <Show when={selectedId() && !change()}>
                        <option value="">Change unavailable</option>
                      </Show>
                      <For each={workspace()!.changes}>
                        {(item) => (
                          <option value={item.id}>
                            {item.title} · {STATUS[item.status]}
                          </option>
                        )}
                      </For>
                    </select>
                  </label>
                </Show>
                <Show
                  when={change()}
                  fallback={
                    <div class="seo-empty">
                      <h3>
                        {props.block?.changeId ? "Change unavailable" : "Ready for your first fix"}
                      </h3>
                      <p>
                        {props.block?.changeId
                          ? "This saved change couldn’t be found. Reload to check again."
                          : "Your bot prepares a focused change for review."}
                      </p>
                      <button
                        type="button"
                        class="btn"
                        disabled={busy() || props.disabled || !review?.requestSeo}
                        onClick={() => void prepare()}
                      >
                        Prepare fixes
                      </button>
                    </div>
                  }
                >
                  {changeReview()}
                </Show>
                <section class="seo-autopilot">
                  <div class="seo-section-head">
                    <div>
                      <h3>SEO autopilot</h3>
                      <p class="seo-muted">
                        {binding()?.autopilot.enabled
                          ? `${workspace()!.weeklyPrsUsed} of ${binding()?.autopilot.weeklyPrCap} pull requests this week`
                          : "Prepare changes for review on a schedule."}
                      </p>
                    </div>
                    <span class="seo-state">
                      {!binding()?.autopilot.enabled
                        ? "Off"
                        : workspace()?.autopilotPaused
                          ? "Paused"
                          : "On"}
                    </span>
                  </div>
                  <p class="seo-muted">
                    Existing page titles and descriptions only. Pull requests stay open for review;
                    nothing merges automatically.
                  </p>
                  <Show when={binding()?.autopilot.enabled}>
                    <p class="seo-muted">
                      {cadence()}
                      <Show when={nextRun()}>{(next) => <> · Next {next()}</>}</Show>
                    </p>
                  </Show>
                  <Show
                    when={showAutopilot()}
                    fallback={
                      <div class="seo-actions">
                        <button
                          type="button"
                          class="btn quiet"
                          disabled={busy() || props.disabled}
                          onClick={() => {
                            setWeeklyCap(binding()?.autopilot.weeklyPrCap ?? 2);
                            setShowAutopilot(true);
                          }}
                        >
                          {binding()?.autopilot.enabled ? "Edit limits" : "Set up autopilot"}
                        </button>
                        <Show when={binding()?.autopilot.enabled}>
                          <button
                            type="button"
                            class="text-btn"
                            disabled={busy()}
                            onClick={() => configure(false)}
                          >
                            Turn off
                          </button>
                        </Show>
                      </div>
                    }
                  >
                    <p class="seo-note">
                      Run an SEO review: {cadence()}. Open up to {weeklyCap()} routine draft{" "}
                      {weeklyCap() === 1 ? "pull request" : "pull requests"} per week.
                    </p>
                    <label class="seo-cap">
                      Pull requests per week
                      <select
                        value={weeklyCap()}
                        disabled={busy()}
                        onChange={(event) => setWeeklyCap(Number(event.currentTarget.value))}
                      >
                        <For each={[1, 2, 3, 4, 5]}>
                          {(count) => <option value={count}>{count}</option>}
                        </For>
                      </select>
                    </label>
                    <div class="seo-actions">
                      <button
                        class="btn"
                        type="button"
                        disabled={busy() || props.disabled}
                        onClick={() => configure(true)}
                      >
                        {binding()?.autopilot.enabled ? "Save limits" : "Allow SEO pull requests"}
                      </button>
                      <button
                        type="button"
                        class="text-btn"
                        disabled={busy()}
                        onClick={() => setShowAutopilot(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  </Show>
                </section>
              </Show>
            </Show>
          </>
        }
      >
        {(setup) => (
          <ConnectionsView
            bot={setup().bot}
            providers={setup().providers}
            provider="github"
            onReturn={() => {
              setConnecting(false);
              void reload();
              void readRepositories();
            }}
          />
        )}
      </Show>
    </div>
  );
  const open = () => {
    setTab("preview");
    setError(undefined);
    setConnecting(false);
    void reload().then(() => {
      if (!disposed && !binding()) editBinding();
    });
    review?.open({
      id,
      title: "SEO fixes",
      eyebrow: "Repository work",
      closeLabel: "Close SEO fixes",
      trigger,
      content,
      size: "document",
    });
  };
  createEffect(
    on(
      () => props.epoch,
      () => {
        if ((openHere() || props.block) && !busy()) void reload();
      },
    ),
  );
  createEventListener(window, "focus", () => {
    if (openHere() && !connecting()) void reload();
  });
  onCleanup(() => {
    disposed = true;
    generation++;
    detailGeneration++;
    review?.close(id);
  });
  return (
    <Show
      when={props.block}
      fallback={
        <button
          ref={trigger}
          type="button"
          class="text-btn seo-entry"
          aria-expanded={openHere()}
          onClick={open}
        >
          <AppGlyph appId="github" />
          SEO fixes<span aria-hidden="true">↗</span>
        </button>
      }
    >
      <section class="seo-card">
        <div class="seo-card-head">
          <span class="seo-binding-icon">
            <AppGlyph appId="github" />
          </span>
          <div>
            <h3>
              {change()?.title ??
                (props.block?.purpose === "connect" ? "Connect product repository" : "SEO fixes")}
            </h3>
            <p>{change() ? STATUS[change()!.status] : "GitHub · Repository work"}</p>
          </div>
        </div>
        <p class="seo-card-summary">
          {change()?.summary ??
            (props.block?.purpose === "connect"
              ? "Choose the repository for your product’s SEO changes."
              : "Review your bot’s repository changes and their status.")}
        </p>
        <button
          ref={trigger}
          type="button"
          class="btn quiet"
          aria-expanded={openHere()}
          onClick={open}
        >
          {props.block?.purpose === "connect" && !binding()
            ? "Connect repository"
            : "Review changes"}
        </button>
      </section>
    </Show>
  );
}
