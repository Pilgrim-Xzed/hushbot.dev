# Coding engine study: AgentAPI lessons and the Hush implementation plan

Research date: 2026-10-13. Status: design proposal supported by source inspection and a local OpenCode protocol experiment; the general coding engine is not implemented in Hush yet.

## Decision

Use OpenCode's native server behind a small Hush-owned coding interface. Hush owns authorization, durable jobs, interactive chat, verification, and GitHub delivery. OpenCode owns the coding session and its local tools. E2B is an optional execution adapter; an offline fake remains the default for development and tests, with a self-hosted execution option required for production parity.

AgentAPI is a useful architectural reference. Its upstream repository was archived on September 13, 2026 and explicitly marks the project deprecated and unmaintained. Do not introduce it as the primary production dependency. A compatibility adapter can be considered if a future CLI lacks a native protocol; do not build that adapter speculatively. [AgentAPI status](https://github.com/coder/agentapi/blob/7c468d5b25ec9d3d76c41313cf4e08904ff5968d/README.md)

This study concerns coding execution. The earlier [OpenCode desktop study](opencode-desktop-study.md) addresses Hush's renderer and chat architecture; its historical descriptions should not be treated as the current implementation.

## What to take from AgentAPI

Source reviewed: AgentAPI `7c468d5b25ec9d3d76c41313cf4e08904ff5968d`; runtime source matches release `v0.12.2` apart from the deprecation notice. AgentAPI itself was not executed in this study.

| Pattern | Hush application |
| --- | --- |
| Separate process IO, conversation, and event delivery | Keep the engine adapter independent of bot personas and UI. SEO, review, debugging, and implementation use the same runner. |
| Register subscribers with an initial snapshot | Reconcile engine state before presenting live changes; preserve Hush's existing durable event cursor. |
| Bound subscriber queues; disconnect slow consumers | Coalesce activity updates and recover from snapshots without blocking the job. |
| Inject clocks, IO, and readiness checks | Run the same offline conformance suite against fake and native adapters. |
| Atomic state files and bounded shutdown | Persist meaningful transitions through Hush repositories and use owned-process termination deadlines. |

These patterns are visible in AgentAPI's [conversation boundary](https://github.com/coder/agentapi/blob/v0.12.2/lib/screentracker/conversation.go), [event emitter](https://github.com/coder/agentapi/blob/v0.12.2/lib/httpapi/events.go), [state persistence](https://github.com/coder/agentapi/blob/v0.12.2/lib/screentracker/pty_conversation.go), and [process supervisor](https://github.com/coder/agentapi/blob/v0.12.2/lib/termexec/termexec.go).

Replace terminal-specific assumptions. AgentAPI's successful message response means execution started; terminal stability cannot distinguish completion from a question or permission wait. Screen text is not a typed result, and restoring a transcript does not restore an agent's execution state. Its experimental ACP transport automatically approves permission requests; that behavior must not carry into Hush. [HTTP contract](https://github.com/coder/agentapi/blob/v0.12.2/lib/httpapi/models.go), [ACP permission handling](https://github.com/coder/agentapi/blob/v0.12.2/x/acpio/acpio.go)

## One engine, task-specific authority

Task mode, allowed actions, and delivery policy are separate fields. A mode name is not authorization.

| Mode | Workspace actions | Result | External delivery |
| --- | --- | --- | --- |
| Review PR | Inspect a pinned base/head diff and relevant context | Findings with file, side, line, severity, and evidence | Private chat result by default; GitHub review only under explicit delivery policy |
| Fix or implement | Edit an isolated checkout and run bounded checks | Patch, summary, check evidence, limitations | Draft PR when authorized |
| Investigate | Inspect source; run authorized diagnostics | Explanation with source evidence and reproduction | No repository writes |
| Refactor, tests, or docs | Edit within configured scope | Patch and appropriate verification | Same draft-PR mechanism as fixes |

PR review must work for repositories where the user has read access. The existing GitHub adapter's writable-repository filtering is appropriate for writes but needs a mode-aware read path. Review findings must stay attached to the reviewed head SHA; a moved head makes them stale rather than silently relocating line comments.

A review can offer **Fix finding**, creating a linked editing run with its own authority check. It must not silently convert the review session into a writer. Running tests executes repository code even in review mode, so use an isolated execution environment and describe review mode as preventing repository delivery, not as making code execution harmless.

## End-to-end flow

```mermaid
flowchart LR
  A[Chat request or autopilot trigger] --> B[Durable Hush coding run]
  B --> C{Repository access ready?}
  C -->|No| D[Install app and choose repository in chat]
  D --> B
  C -->|Yes| E[Isolated OpenCode workspace]
  E --> F[Persist patch or findings]
  F --> G[Independent verification]
  G --> H[Authorized GitHub delivery]
  G --> I[Chat result and sidebar preview]
  H --> I
```

1. Create a run before asking for setup. Record owner, bot, originating chat, requested mode, target, task scope, and a deduplication key.
2. If access is missing, render the GitHub App card and repository picker. Verify installation access, selected repository, and requested permissions on the backend. Resume the same run exactly once after binding; the user should not retype the task. Installation alone is not repository selection or permission to publish.
3. Resolve immutable source SHAs. Export source through a trusted backend path; do not give the sandbox a persistent GitHub credential or token-bearing remote URL.
4. Provision a dedicated coding workspace and authenticated OpenCode server. Persist workspace/session identifiers before submitting the prompt. Concurrent editing runs get separate workspaces.
5. Translate native events into compact Hush activity. Questions and permission requests become existing-style interactive chat components. A disconnected UI does not stop the job.
6. Stop edits, collect actual changes or structured findings, validate their schema and scope, and persist artifacts before releasing the machine.
7. Verify the exact patch in a clean execution environment without model or GitHub write credentials. Store actual command identity, exit code, timeout, source SHA, and patch digest. Agent prose is not verification evidence.
8. Recheck current authority and repository access, then deliver through the trusted GitHub adapter. Persist the delivery receipt and show a concise result. Delivery retries reuse the saved patch and reconcile an uncertain PR creation before attempting another write.

No-change, partial, failed, and cancelled runs retain useful artifacts and truthful check status. A result can be ready while delivery needs retry; a GitHub outage should not restart coding.

## Minimal implementation boundary

Add one provider-neutral `CodingRunner` boundary in core. Its conceptual operations are:

| Operation | Responsibility |
| --- | --- |
| `open` | Prepare or reconnect to an authenticated engine session under a specified workspace policy. Return opaque session references. |
| `submit` | Submit a correlated instruction to that session and report acceptance, not completion. |
| `inspect` | Read authoritative turn state, pending inputs, and available result references. |
| `watch` | Supply normalized live activity; disconnecting the consumer does not cancel execution. |
| `respond` | Answer a particular question or permission request after Hush authorization. |
| `cancel` | Abort the active turn; supervisor teardown follows a bounded deadline if necessary. |
| `collect` | Export actual tracked and untracked changes, findings, and available evidence after edits have stopped. |
| `close` | Release resources only after Hush persists recoverable artifacts and the terminal result. |

Keep SDK types, URLs, credentials, provider flags, and vendor event names in adapters. Do not create a plugin registry or generic workflow language for the first release.

Hush's service owns a durable run record: version, state, owner/bot/chat references, config revision, immutable target SHAs, engine/session/turn references, lease, deadlines, budget, pending input, artifact references, and delivery receipt. Existing repository boundaries should provide memory and Prisma implementations. Store content only in authorized task/artifact storage; production logs contain opaque identifiers and safe error codes.

Use run states `queued`, `setting_up`, `running`, `waiting_for_input`, `verifying`, `delivering`, `completed`, `failed`, and `cancelled`. Connectivity is separate from execution state. Result outcome (`changed`, `no_changes`, `partial`, or `findings`) and delivery status are separate from the run lifecycle.

Use compare-and-swap versions and expiring worker leases to prevent duplicate execution. A Hush request ID deduplicates Hush requests; it does not establish an upstream exactly-once guarantee. If submission times out, inspect the persisted correlated turn before retrying. If acceptance cannot be determined, mark the run for recovery rather than blindly submitting twice.

## Fit with the existing Hush implementation

Paths below are relative to this repository and describe the working tree at the research date.

| Existing seam | Reuse and required change |
| --- | --- |
| `packages/core/src/agent.ts` | Keep the conversational model/tool loop. OpenCode owns its own file/shell loop and should not be forced into `AgentRuntime`. |
| `packages/core/src/delegate-tool.ts`, `executor.ts` | Ordinary delegation waits for child prose and ties child lifetime to the parent. Add a durable coding tool returning a run reference; coding jobs must survive the parent reply. |
| `packages/core/src/repos.ts`, `memory.ts`, `packages/db/src/repos.ts` | Add coding-run/config persistence and concurrency semantics alongside existing repositories. |
| `packages/core/src/jobs.ts`, `apps/worker/src/tasks.ts` | Add bounded start/reconcile/verify/deliver handlers with durable state. Do not occupy the serial in-process queue with an entire long model session; recover due runs through the existing scan mechanism. |
| `packages/core/src/events.ts`, `packages/contracts/src/chat.ts` | Reuse account/bot authorization and durable event replay. Emit coding-run invalidation/status references; fetch authorized result snapshots separately. |
| `packages/adapters/src/oauth/github-app.ts`, `github-repo.ts` | Reuse verified installation/repository access and trusted PR delivery. Add general source/patch and read-only review capabilities without weakening existing checks. |
| `packages/core/src/seo.ts`, `seo-repo.ts`, `seo-schedule.ts` | Keep bounded SEO behavior intact. General coding scope, results, and consent should not be disguised as an SEO change. |
| `apps/web/src/AppRequestCard.tsx`, `QuestionCard.tsx`, `SeoWorkflow.tsx` | Reuse connection, question, repository-selection, and review interaction patterns. |
| `apps/web/src/ChatThread.tsx`, `MarketingReview.tsx`, `ChatDocumentPreview.tsx` | Render one coding-run card and open details in the existing sidebar host. Avoid a separate coding dashboard. |
| `apps/web/src/BotSessions.tsx`, `WorkspaceSidebar.tsx` | Show coding status independently of the conversational run; the parent bot may have finished speaking while coding continues. |
| `packages/core/src/computer.ts` | Keep the signed-in browser computer separate. It shares owner context and must not become the execution environment for untrusted repository scripts. |

The existing SEO workflow has bounded source/patch limits and checks that can be explicitly `not_run`. Those contracts cannot be silently widened into a general coding engine, nor can existing SEO autopilot consent authorize arbitrary code changes.

## Chat and autopilot experience

Use one updating card per run: concise title, repository, current phase, and **Stop**. Show the next required action only when blocked. Do not stream reasoning or every terminal command as separate chat messages.

Clicking the title opens a sidebar preview with **Overview**, **Files** or **Findings**, and **Checks**. Findings open the relevant file and line. Check output is available on demand and treated as untrusted content. Preserve chat position and focus on close. Use existing typography, semantic tokens, buttons, spacing, and preview primitives.

Repository setup belongs in the conversation: **Connect GitHub → Choose repository → Continue**. Advanced settings appear progressively: branch, working directory, verification commands, allowed paths, model/budget, and delivery policy. Validate repository-proposed setup commands before execution; detecting a command is not granting it authority.

Autopilot is a stored policy for a particular repository and task scope, not an unlimited agent permission switch. Configure review/fix modes, trigger or cadence, permitted paths/actions, run and spending caps, and whether draft PRs or review comments may be delivered. Do not ask again for actions already covered by that policy. Pause only for missing access, ambiguous product decisions, or actions outside its scope. Recheck revocation before submission and delivery; cancelling also revokes the run's model access. Changing repositories requires new scope confirmation.

For a typical CMO bot, the useful default is: identify an actionable site issue, prepare and verify the patch, open an authorized draft PR, and report the result. Merging and deployment remain separate capabilities. The same engine can review incoming PRs without inheriting write authority from that CMO workflow.

## Native OpenCode protocol: verified behavior and limits

Source and binary inspected: OpenCode `v1.19.0`, commit `add9b4ba5adfb895934cb1bf46f590342cec68d2`. The local experiment used a checksum-verified isolated binary and a deterministic fake model endpoint. It executed actual read/edit tools and an independent failing-then-passing test. No paid model, E2B machine, or GitHub write was used.

Seventeen checks passed across version/authentication, file changes, independent test execution, work continuing without SSE, history reconciliation, caller-validated JSON results, read-only tool configuration, permission wait/resume, question wait/resume, abort, and typed progress. This establishes protocol feasibility, not model quality, production crash recovery, or cloud delivery readiness.

Important adapter rules:

- Use the established `/session`, `/event`, `/permission`, and `/question` API family consistently. The SDK's `/v2/client` import does not mean every method uses the newer `/api/session` protocol. Pin and test the chosen client and binary together. [Server API](https://opencode.ai/docs/server/), [SDK](https://opencode.ai/docs/sdk/)
- A `204` from `prompt_async` is acceptance. Correlate the final assistant response to the submitted user turn, reconcile status and unresolved requests, and reject errors or truncation as full success. A completed intermediate tool step is not a finished task.
- Legacy `/event` is live-only. Reconnect on errors and clean EOF, then reconcile messages, status, questions, and permissions. Do not resubmit a prompt because SSE dropped, and do not append deltas already contained in a recovered snapshot.
- Native `format: text` and `format: json_schema` both reproduced a persisted-history serialization failure returning HTTP 400 in this version. Omit that option and validate JSON text or a collected artifact in Hush until a replacement passes a round-trip regression. The experiment's structured-result check means caller validation, not working native structured output. [Format schemas](https://github.com/anomalyco/opencode/blob/v1.19.0/packages/schema/src/v1/session.ts), [message persistence](https://github.com/anomalyco/opencode/blob/v1.19.0/packages/opencode/src/session/message-v2.ts)
- Keep durable permission policy in Hush and send per-request `once` or `reject`; native `always` can affect other sessions in the engine instance. Pending native questions/permissions are not durable across server replacement. Reconcile them and require a fresh request when the original no longer exists.
- Do not use concurrent prompts on one session as independent jobs. Do not assume a fork carries its parent's policy. Separate editing workspaces and explicitly apply each profile.

## Execution security and efficiency

Use a pinned, prebuilt image containing OpenCode and supported toolchains. Start with an isolated home/config/cache environment, authenticated private ingress, and trusted configuration outside the checkout. Explicitly disable sharing, telemetry, automatic updates, project configuration, external plugins/skills, and unnecessary tool servers. Setting only `OPENCODE_CONFIG` is insufficient: project configuration can load later and introduce executable tools or plugins. Pure mode alone is also insufficient. [Configuration loader](https://github.com/anomalyco/opencode/blob/v1.19.0/packages/opencode/src/config/config.ts), [tool loading](https://github.com/anomalyco/opencode/blob/v1.19.0/packages/opencode/src/tool/registry.ts)

OpenCode supports Vercel AI Gateway, but a master Gateway key must not be available to arbitrary repository commands. Give the sandbox a short-lived run token for a trusted model broker that enforces allowed models, expiry, request size, and budget; the broker retains the Gateway key and does not log content. Configure both primary and auxiliary models. Treat native cost values as estimates, not billing authority. External providers remain optional adapters. [Vercel's OpenCode configuration](https://vercel.com/docs/ai-gateway/coding-agents/opencode)

Keep GitHub writes outside the sandbox. Collect tracked and untracked files, deletions, and renames. Apply validated patches with path, symlink, size, binary, and executable-mode handling; general code changes need a real patch/source contract rather than the SEO text-file subset. Verification executes untrusted code in a separate environment with bounded resources and network access. Bind the final delivery to the verified patch digest and reject changes made after verification.

Improve efficiency through prebuilt environments, scoped source context, bounded repair attempts, and deterministic Git operations. Cache dependencies only across appropriate trust boundaries; do not share writable caches across unrelated tenants or untrusted branches. Release idle resources after preserving recoverable state. A machine destroyed while awaiting input may require a new session, so do not promise transparent continuation without a tested checkpoint path.

## First implementation slice and acceptance criteria

Deliver two vertical flows through the same interface: **review a PR → findings in the chat sidebar**, and **fix a failing test → independently verified draft PR**. This exercises both read and write policies before adding SEO autopilot or more coding modes.

1. Add coding contracts, memory/Prisma persistence, fake runner, and offline lifecycle tests. Cover leases, duplicate setup callbacks, submission ambiguity, cancellation, revocation, and parent-chat completion.
2. Add the pinned OpenCode adapter and optional isolated runtime. Promote the exploratory protocol checks into a maintained opt-in smoke test; keep ordinary tests offline and deterministic.
3. Add GitHub source/review access and trusted patch delivery. Test moved heads, read-only access, lost PR responses, duplicate queue deliveries, and recovery without rerunning the model.
4. Add one chat card, setup interaction, and sidebar result viewer using existing components. Test focus restoration and actions against stale run versions.
5. Add scoped autopilot using the same service. Enforce limits outside the agent and verify pause/revocation at every external-write boundary.

Acceptance requires persisted artifacts before teardown, truthful command/check evidence, no duplicate PR after uncertain delivery, no lost job when chat closes or the parent replies, and explicit recovery when the engine process disappears. Provider credentials, repository content, and raw engine logs must never leak into product logs. No engine is production-ready merely because its happy-path prompt returns text.
