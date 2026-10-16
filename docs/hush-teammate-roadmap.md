# Hush teammate roadmap and implementation checklist

Prepared 15 October 2026. This turns the [Hush, Grok Bot, and ChatGPT Dots audit](research/teammate-gap-audit-2026-10-15.md) into work that can be assigned, implemented, and accepted.

**The goal:** make Hush a dependable workspace where people can keep talking while bots work, receive usable deliverables, and collaborate with clear permissions. Preserve the accepted visual design; the largest gaps are behavior and delivery.

## Scope and how to use this checklist

The audit describes commit `e013379`. Reply-thread and gather work was present in the working tree afterward and needs reconciliation before implementation starts. An unchecked item means its acceptance criteria have not been verified for this roadmap; it does not necessarily mean no implementation exists.

Competitor findings combine official documentation with an existing Grok conversation inspected in the installed app. Fresh Grok requests were blocked by subscription/refresh errors. There is no live comparative benchmark proving which product is faster, smarter, or more reliable. Recommendations below are product judgments, not claims that every competitor already implements them.

Muse, WhatsApp, and Telegram are excluded. This document does not authorize new deployments, migrations, purchases, or external messages.

For each item, record an owner, implementation issue/PR, and acceptance evidence before checking it off. Keep the identifiers below when splitting work into tickets.

## Preserve these decisions

- Keep the compact workspace, accepted color theme, light default, square sidebar avatars, computer panel, and current message presentation. Keep the original onboarding screen.
- Preserve whole-message-block delivery, durable chats, child-task delegation, native questions/reviews, private sign-in, computer takeover, Spaces, schedules, scoped grants, and existing channel permissions.
- Follow [AGENTS.md](../AGENTS.md): anonymous onboarding; no email, name, phone, or IP columns; no credentials or user content in logs; no analytics or telemetry; no third-party calls in core.
- Keep Hush credentials hashed and the account number returned only once. Connected third-party credentials remain adapter-encrypted secrets, with core receiving opaque references.
- Keep self-host operation and provider-neutral interfaces. External adapters stay optional; deterministic offline tests remain the default.
- Use semantic color tokens and existing UI primitives. Introduce controls when they enable a real action, with minimal copy.

## Delivery order

| Stage | Work | Exit condition |
| --- | --- | --- |
| 0 — Reconcile | R00 | Current implementation and remaining gaps are clear. |
| 1 — Reliability | R01–R04 | Retries, stopping, outcomes, and task limits behave honestly. |
| 2 — Continuous conversation | R05–R09 | Owners can steer work, answer questions, and return to useful progress. |
| 3 — Deliverables and collaboration | R10–R16 | One real assignment flows through files, a channel, specialists, and review. |
| 4 — Durable workspace | R17–R20 | Decisions, results, revisions, and ownership survive long-term use. |
| 5 — Repeatable value | R21–R25 | A narrow workflow becomes easy to start and repeat. |
| 6 — Validation and release | R26 and release checklist | Evidence supports the product claims and the release is recoverable. |

Some work can run in parallel. R01 is a foundation for R05. R02/R03 underpin recovery. Define R12 permissions before enabling shared execution or document access. R10/R11 are required for the end-to-end deliverable demonstration and provide artifact foundations for handoffs, search, and export. Start bounded context work in R08 before expanding background work.

## Stage 0 — Reconcile the current product

- [x] **R00 — Establish the implementation baseline.** Compare current changes and merged work with the audit. Review reply threads and gather-related work, identify what already works, and link its tests/PRs. Classify every item as missing, partial, implemented but unverified, or accepted.

  **Done when:** the checklist reflects the current branch, existing work is reused, and no parallel implementation is duplicated. Distinguish bot reply threads from channel threads and task sessions. Review Gather's owner-requested bot-answer path separately from persistent channel orchestration; verify its context/tool access, contracts, and persistence before counting it as accepted. If its call transport ships, verify signaling retention, network-address exposure, and self-host connectivity against the privacy invariants.

  Agree on one state vocabulary across messaging, execution, and notifications: accepted/queued, steering received/applied, stopping/stopped, awaiting input, incomplete, failed, and achieved. A request receipt must not imply successful execution.

  **Baseline (15 October 2026, dev `77946bc`):** recorded in the [implementation baseline](research/teammate-implementation-baseline-2026-10-15.md), which classifies every item with file and line evidence, describes the uncommitted reply-thread and Gather snapshot and the unmerged message-queue branch (`claude/jovial-davinci-a8b54f`), and fixes the shared state vocabulary (run status for the lifecycle, run outcome for the conclusion, message receipts as a third axis). Stage 1 statuses at that commit: R01 partial, R02 partial, R03 partial, R04 missing. The reply-thread slice and the queue branch are reused by R16 and R05 rather than rewritten. The reply-thread and Gather slices have since landed on dev in PR #47 (`6197b13`), which Stage 1 builds on. The queue branch lands only after R01, because it removes the busy refusal that today backstops a duplicated send.

## Stage 1 — Make execution dependable

- [x] **R01 — Preserve send identity through retries.** Keep a stable pending message nonce until acceptance or rejection is resolved. Reconcile uncertain delivery after timeouts and reconnects. Separate retrying message delivery from rerunning an accepted task; retries of external actions need their own safeguards. Those safeguards are out of scope for R01: a tool's idempotency key derives from `(runId, callId)` in later work (see `callIdFor` in the executor), never from the chat nonce, which identifies the owner's message alone; `publish-deliver.ts` already keys deliveries by item id. The Pet window keeps its own retry rule for now (it reuses a nonce whenever the retried text matches); aligning it with the composer's pending-send record is a follow-up.

  **Done when:** a response lost after server acceptance produces one message and one task when retried. Reload/reconnect recovers the pending state. A deliberate repeat remains a new assignment.

  **Evidence (Stage 1):** the web keeps one pending-send record per bot (`apps/web/src/lib/pending-sends.ts`) with its nonce until the server accepts or refuses it; the server replays a held nonce, refuses a reused one with another payload (`SEND_MISMATCH`), answers a busy bot with a typed `RUN_ACTIVE`, and starts one driver per run. Tests: api `replays a retried send and rejects chat on unknown bots` (one message and one run, `replayed: true`) and `a replay of a queued run whose driver never claimed starts it once`; core `is idempotent on clientNonce` and `refuses a nonce replay whose words differ, writes nothing, and never repeats either text`; web `an unknown outcome keeps the send under its nonce and replays it on the next connected frame`, `a pending send survives a reload and replays after the first connected frame with its stored model and effort`, `a stream copy of a send its answer already accepted never settles the next identical send`; repeats: core `takes the same words under a fresh nonce as a new assignment once the bot is free`, web `a deliberate repeat after a settled send is a new message under a new nonce`.

- [x] **R02 — Make Stop truthful and recovery explicit.** Surface Stop RPC failures and distinguish stop requested, stopping, and stopped. Preserve partial outputs and child-task state. Define resumable checkpoints and pause semantics where supported; do not label a canceled task as resumable without retained state. Implement interrupt-and-replace only after cancellation boundaries are reliable.

  **Done when:** stopping during a tool call cannot falsely report that all work has ceased. The UI explains actions that already completed or are still settling. Recovery does not silently repeat an external side effect, and the computer has only one active controller.

  **Evidence (Stage 1):** `chat.stop` answers `idle`, `stopping` or `stopped` (stopped only once the run and every sub task it delegated settled); the request is durable (`Run.stopRequestedAt`, `run.stopping`); a result that returns after the stop is kept, and only calls that never returned read interrupted; the composer says Stopping… and Couldn’t stop, and a stopped reply counts finished and interrupted calls. Tests: core `stop() says stopping while a tool call settles, then keeps the result it returned and cancels`, `parallel calls after a Stop: a call that returns later still lands, an error before it is skipped, and Stop reads stopping until both settle`, `a call the runtime starts after the Stop never runs: it reads interrupted`, `a parent whose sub task is still settling reads stopping and stays marked until the sub task settles`, `stop() with no live driver closes out the stranded run, then reports idle`; adapters `parallel calls: the runtime waits for every call the SDK left running and reports each as it settles`; api `a stop mid-tool reads stopping, and chat.get carries the mark until run.cancelled`; web `Stop waits for the server: a refused stop says so and stays pressable, and the run's end clears it`, `a stopped reply counts the actions that finished and were interrupted`, `no Resume or Continue is offered on a stopped reply`. A retry after a provider error still happens only before any tool block exists, and one computer driver per bot is unchanged. No checkpoint exists, so nothing is labelled resumable; a run stranded by a restart reads Interrupted by a restart, never an owner's Stop.

- [ ] **R03 — Separate run termination from task achievement.** Represent achieved, awaiting input, incomplete/budget exhausted, canceled, and failed outcomes. Require task-appropriate evidence or a delivered artifact before claiming success. Retain existing specialist checks and replace empty generic “Done” fallbacks with an honest outcome.

  **Done when:** budget exhaustion, an empty answer, a missing file, and a failed tool cannot appear as successful completion. A completed task links its result and states any unresolved portion. Users can tell what was verified.

  **Evidence (Stage 1):** a run records an outcome and reason beside its status (`packages/core/src/run-outcome.ts`), derived from what the server holds, never from the model's words; the server no longer writes a "Done." reply; every surface reads one label helper (`runOutcomeLabel`) and a task row says Done only for an achieved run. Tests: adapters `reports why the loop ended: end_turn, budget, length, other`; core `deriveOutcome decision table` rows, `records a step budget cut as incomplete, keeping the partial reply`, `ends an empty reply as incomplete without a word (replaces the Done. fallback)`, `a reply whose runtime never said it was done is not achieved`, `an SEO review card ends by its change's structural checks, a coding card is not verified`, `a research run that ends its turn with words but presents no brief is not achieved`, `an empty sub task hands back incomplete, never Done`, `a parent whose sub task fell short is not achieved; one whose sub task achieved is`; web `settled runs say how they ended from their outcome`, `a task row says Done only for a run that achieved its task, and why one fell short`, `a run that fell short after the owner's message reads Sent, then Not verified, never Done`. **Open:** a failed or refused file tool call reads Not verified, but a file the model claims only in its words, with no tool result, cannot be checked until R11 gives files durable records; the box stays unchecked until then.

- [x] **R04 — Add task archive and restore.** Define active-task limits separately from retained history. Stop completed child sessions from permanently consuming the task creation allowance. Preserve result links and make archive behavior explicit for running work.

  **Done when:** the owner can finish and archive tasks, create new work, restore history, and open old deliverables without broken links or hidden execution.

  **Evidence (Stage 1):** task sessions (sub tasks, delegate children, reply threads, the Gather session) can be archived when idle and restored; `BOT_SESSION_LIMIT` counts open ones only; an archived task takes no sends, replays, claims or schedule firings and stays reachable by id. Tests: core `an idle task archives to free a slot, keeping its id, history and listing, and closes to sends`, `a working task is refused RUN_ACTIVE without being stopped, then archives once its run ends`, `waits for a send already inside the bot lock, so its run never lands on a shelved task`, `restore is idempotent and checks the open-sessions cap and the plan again`, `counts only open sub tasks toward the cap: archived ones leave room`, `the <task id> a parent was handed still resolves to the sub task's history after archive`, `never claims a stray queued run on an archived task; a restart closes it incomplete, a Stop as stopped`, `advances an archived task's occurrences without firing, and fires again after restore`; api `archives and restores a task session over RPC, publishes bot frames, and refuses sends, roots and working tasks`; db `adds the Stage 1 run and bot columns, keeping every row as it was`; web `an archived task waits behind a collapsed Archived toggle, never working, and restores from its row`, `an archived chat opens from its id read-only with Restore, and a full parent says so with Try again`, `a send refused as ARCHIVED refetches the list, keeps the pending send, and sends it unchanged after Restore`.

**Stage 1 limits and follow-ups.** Deliberately left out: the message queue and follow-ups (R05; the queue branch must keep or replace the `RUN_ACTIVE` backstop), local echo bubbles, resume from a checkpoint, tool signal plumbing (`executeTool(name, input)` is unchanged), a retained-history cap, and auto-archive of delegate children. A Stop with several sub tasks can take longer than the client's 20 s wait (the composer then keeps Stopping… from the server's mark), and a call that never returns keeps its run Stopping. `run.stopping` carries no server time. The `tool` failure reason is reserved and not yet produced; a sign-in, a private sign-in in progress and a human check all record `human_check`; a reply whose model retried past a failed call reads Not verified, because tool blocks hold no arguments to tell a retry from another call. A scheduled human check followed by a silent occurrence no longer reads Needs you. Gather's room reads run status only (a stopped Gather run reads failed there). Archived sessions keep their schedules editable, the command palette shows no archived marker, the Threads area has no Archive action, and root bots are not archivable. A send made while the plan is lapsed, the task archived or the session ended goes out by itself once the plan returns, the task is restored or the same owner signs in again. Release order: a desktop build that reads `RUN_ACTIVE` like `CONFLICT` and expects no server-written "Done." should ship before an API with these changes reaches the servers older desktops call; until then an older desktop shows Something went wrong. for a busy send and an empty row for an empty reply.

Implementation areas: [chat service](../packages/core/src/chat.ts), [executor](../packages/core/src/executor.ts), [model runtime](../packages/adapters/src/model-runtime.ts), [bot services](../packages/core/src/services.ts), and [workspace screen](../apps/web/src/screens/Home.tsx).

## Stage 2 — Let the conversation continue while work proceeds

- [ ] **R05 — Accept follow-ups during active work.** Persist ordered follow-ups and distinguish a correction to the current assignment from a new queued assignment. Show whether a message is received, queued, or incorporated. Apply steering at safe execution boundaries and recheck permissions before actions.

  **Done when:** a mid-task correction changes the eventual result, survives reconnect, and is acknowledged only after incorporation. A second independent request is not mistaken for a replacement. No competing computer actions start.

- [ ] **R06 — Show useful progress and recovery.** Expose retry/backoff, external dependency waits, disconnected state, and blocked work. Show meaningful completed steps and the next dependency. Provide safe Continue/Retry paths after restart or failure using retained task state.

  **Done when:** a long task remains understandable without repetitive click narration. Progress is based on execution evidence; there are no invented percentages or fake activity. Restarted work has an honest status and a usable next action.

- [ ] **R07 — Preserve questions without blocking unrelated work.** Persist questions with the task, exact dependency, intended respondent, and answer binding. Let children and scheduled work escalate a blocker. Continue only work that does not depend on the answer. Keep required approvals distinct from optional clarifications.

  **Done when:** answering later resumes the correct task with the correct answer. Independent subtasks can finish meanwhile. An unanswered approval never becomes permission through timeout or a guessed answer.

- [ ] **R08 — Bound context and preserve task continuity.** Introduce context budgets, task summaries, current decisions, and source/artifact references. Retain useful tool outcomes and image references without replaying the entire transcript forever. Make superseded instructions clear and retrieve source material when detail is needed.

  **Done when:** a long conversation stays within the configured context budget, recalls current requirements and output locations, and does not revive a superseded instruction. Summaries preserve provenance and cannot grant permissions.

- [ ] **R09 — Add an attention inbox and completion notices.** Extend existing opt-in notifications to generic completion/failure. Persist items requiring attention, deduplicate them per task, support quiet hours, and link back to the relevant result or blocker. Keep external notification text content-free.

  **Done when:** an owner returning later can find finished work, failures, questions, and reviews. Dismissed items stay dismissed, reconnects do not create duplicates, and OS notifications do not expose chat content.

Implementation areas: [composer](../apps/web/src/MessageComposer.tsx), [chat thread](../apps/web/src/ChatThread.tsx), [executor](../packages/core/src/executor.ts), [workspace store](../apps/web/src/lib/workspace-store.ts), and [notification policy](../apps/web/src/lib/notify.ts).

## Stage 3 — Deliver actual work and make the team workspace real

- [ ] **R10 — Support real input attachments.** Add owned file storage, attachment references, previews, and extraction. Prioritize screenshots/images, PDFs, and the document/spreadsheet formats required by the first workflow. Define supported types, size limits, failure messages, retention, and access checks. Keep small-text import as a convenience.

  **Done when:** a user can attach a real file, verify what was attached, and receive work grounded in its contents. Unsupported or unreadable inputs fail visibly. Files cannot be accessed across unauthorized accounts or channels.

- [ ] **R11 — Deliver downloadable output artifacts.** Give generated files durable owned records with type, version, task association, and preview/download actions. Connect filesystem outputs to this delivery path. Start with formats needed by the chosen workflow, then extend to PDF, spreadsheets, documents, slides, images, and code archives.

  **Done when:** a file created by a bot is actually downloadable and opens correctly. Its card survives reload, respects access checks, and identifies the producing task. Revisions remain discoverable without duplicate result clutter.

- [ ] **R12 — Define shared-work permissions.** Specify who can view, assign, steer, stop, approve, edit, and share each bot/task/document. Use opaque membership identities. Keep personal conversations, computers, connector credentials, and billing ownership separate from workspace membership. Define authority for shared credentials explicitly.

  **Done when:** server-side checks enforce each action, including queued work and live subscriptions. Removing access blocks subsequent retrieval and execution promptly. Joining a channel never grants private bot history or computer control. A fresh child session must not expose account Spaces, files, or tools merely because its transcript starts empty; constrain both its inputs and the results it can share.

- [ ] **R13 — Execute bot assignments in channels.** Turn explicit mentions/assignments into scoped bot work. Provide only permitted channel/thread context, identify the responsible bot and human authority, and return results to the originating conversation. Define how ambiguous or multiple mentions behave.

  **Done when:** a public or private channel can hold a complete assignment and review. Unmentioned bots do not start duplicate work. Private context and connector access do not leak through a bot's participation.

- [ ] **R14 — Hand off to existing specialists.** Extend delegation to target an existing eligible specialist, with a scoped brief, evidence, artifacts, and a visible return path. Preserve child-task delegation. Allow asynchronous progress while maintaining one accountable task owner; bound loops, depth, and resource use.

  **Done when:** a researcher can pass a result to a reviewer and return a reviewed artifact to the owner. Responsibility, failures, cancellation, and blocked permissions remain visible. No specialist silently inherits broader access.

- [ ] **R15 — Complete channel lifecycle controls.** Add permitted membership edits, rename, archive/restore, and deliberate deletion where appropriate. Define visibility changes, treatment of old history, and what happens to active work when a room is archived or access changes.

  **Done when:** owners can maintain rooms over time, archived results remain accessible to authorized members, and revoked members lose access. Visibility changes cannot silently expose private history.

- [ ] **R16 — Validate result-linked replies and channel threads.** Reuse and verify the in-progress bot reply implementation. Attach replies to the exact message/result and pass that context into execution. Add channel reply references where still absent. Make the distinction between a reply, a thread, and a new task clear.

  **Done when:** feedback on an older artifact revises the intended result, preserves context across reload, and obeys the original access scope. Thread navigation and unread state work without creating duplicate assignments.

Implementation areas: [chat contracts](../packages/contracts/src/chat.ts), [channels](../packages/core/src/channels.ts), [delegation](../packages/core/src/delegate-tool.ts), [Spaces](../packages/core/src/spaces.ts), [computer tools](../packages/core/src/computer-tools.ts), and the existing document/image preview components.

### End-to-end acceptance demonstration

- [ ] In a permission-checked channel, attach a synthetic brief and assign a researcher.
- [ ] Change a requirement while work runs; verify that the correction changes the result.
- [ ] Hand off to an existing reviewer with only the context and access needed.
- [ ] Receive a downloadable artifact, give feedback in its reply thread, and obtain a revision.
- [ ] Close/reopen the app, recover the task and final result, and verify that a nonmember cannot access them.

## Stage 4 — Make the workspace durable and user-owned

- [ ] **R17 — Make work memory inspectable and correctable.** Show durable project decisions/preferences with their source, scope, and revision. Support corrections, supersession, and forgetting. Require concurrency-safe updates when several bots edit shared notes. Build on Spaces and rules rather than creating competing stores without a clear purpose.

  **Done when:** the owner can discover why a bot used a remembered instruction, correct it, and verify that later work uses the correction. Memory does not become a personal profile or override grants.

- [ ] **R18 — Search across work.** Add permission-filtered search for messages, channel discussions, tasks, decisions, artifacts, and approval history. Show enough context to identify a result and jump to its source. Keep indexing, revocation, and deletion consistent.

  **Done when:** a user can recover an old decision or deliverable without remembering the bot or channel. Results and snippets never reveal inaccessible content; revoked and deleted items are removed appropriately.

- [ ] **R19 — Add document revision history and restore.** Preserve revisions with opaque authorship, meaningful diffs, and safe restoration. Keep existing latest-revision conflict protection. Restoring an older revision should create a new revision rather than erase later history.

  **Done when:** simultaneous edits do not silently overwrite each other, a bot's change is reviewable, and an authorized owner can restore earlier content while retaining an audit of the change.

- [ ] **R20 — Add portable export, retention, and deletion.** Export owned conversations, tasks, artifacts, and work notes in usable formats, excluding credentials. Define shared-content ownership and retention. Implement deliberate account/bot deletion with job cancellation, schedule cleanup, credential revocation, and removal of owned stored data and indexes.

  **Done when:** export is usable outside Hush and contains no secret material. Deletion has a defined scope and completion state, handles backups according to documented retention, and does not delete another account's independently owned work.

Implementation areas: [Spaces contracts](../packages/contracts/src/spaces.ts), [Space tools](../packages/core/src/space-tools.ts), [rules](../packages/contracts/src/rules.ts), [command palette](../apps/web/src/CommandPalette.tsx), [RPC contracts](../packages/contracts/src/rpc.ts), and persistence adapters.

## Stage 5 — Make useful work easy to start and repeat

- [ ] **R21 — Establish a response pattern.** Answer simple questions directly. For substantial assignments, briefly acknowledge the outcome and next step; show meaningful progress, focused native questions, and a final result with evidence and remaining uncertainty. Keep complete-block delivery and avoid simulated typing delays.

  **Done when:** scripted and consented trials demonstrate appropriate brevity, actual incorporation of corrections, and honest outcome language. Instructions improve behavior without substituting for runtime guarantees in R01–R09.

- [ ] **R22 — Make connector capabilities clear and dependable.** Label browser sign-in separately from API connections. Show supported actions, grants, connection health, and expiration. Do not advertise reserved provider enum entries as implemented integrations. Choose two or three optional adapters around the first repeated workflow.

  **Done when:** the interface accurately represents what a connection can do. Each new adapter has offline conformance coverage, revocable encrypted credentials, and no vendor SDK/configuration in core.

- [ ] **R23 — Turn successful tasks into reusable routines.** Build on existing schedules. Let an owner save a proven process with inputs, permissions, outputs, and review points. Add only the event triggers and dependencies needed by the target workflow; define deduplication, retries, overlap policy, run limits, and pause/history controls.

  **Done when:** a routine can be previewed/tested, enabled, paused, and inspected. Duplicate events do not duplicate side effects; access is checked at execution time and blockers reach the owner.

- [ ] **R24 — Improve the first useful result without replacing onboarding.** Preserve anonymous setup and the original onboarding screen. Offer one concrete first assignment with sample inputs or a user-selected file, clear capability/plan requirements, and a reviewable output. Keep pricing and computer availability honest.

  **Done when:** a new user can understand the product by completing useful work, and exploration never promises unavailable execution. Evaluate a bounded trial separately as a business decision.

- [ ] **R25 — Improve voice capability discovery; evaluate live voice later.** Make local dictation/read-aloud availability and fallbacks clear. Preserve editable transcription and explicit send. If live conversation is justified, design it as an optional provider-neutral adapter with explicit microphone control, transcript handling, and interruption semantics.

  **Done when:** supported local voice works predictably and unsupported environments have a usable fallback. Any later live-voice implementation makes clear whether ending the call also stops background work.

## Stage 6 — Validate the product claim

- [ ] **R26 — Run an outcome-based comparison.** Use the same synthetic tasks, equivalent permissions, and predeclared acceptance criteria across Hush and accessible competitors. Repeat trials, retain manual/local test records, and label observed behavior separately from documentation. Resume fresh Grok trials only when access is available.

| Trial | Required evidence |
| --- | --- |
| Simple question | Correct, appropriately concise answer; time to useful content. |
| Research plus a mid-run correction | Accepted correction reflected in the final artifact. |
| Second independent assignment | No accidental replacement; clear queue and separate results. |
| Missing requirement | Focused question, retained state, safe independent progress. |
| Stop/failure/restart | Truthful state, preserved output, safe continuation. |
| Response lost after acceptance | One task and no duplicated external action. |
| Specialist handoff and review | Clear ownership, scoped context, usable reviewed output. |
| Long-history return | Current decisions retrieved; superseded instructions ignored. |
| Shared channel and access revocation | Authorized collaboration; denied access after revocation. |
| File in, artifact out | Correct extraction, usable output, persistent download. |

Record task success, owner corrections/interventions, elapsed time, recovery behavior, and output usability. Use consented sessions and manual/local records, with no product analytics or telemetry. Do not claim competitive superiority or virality from UI resemblance or one demonstration.

## Release checklist for implementation PRs

Apply these checks to each relevant change; they are future implementation work, not migrations to run merely because this document exists.

- [ ] Update contracts, core behavior, memory repositories, and Prisma repositories together where affected. Keep old stored events/messages readable or provide an explicit migration.
- [ ] Add deterministic offline tests for relevant state transitions, retries, cancellation, authorization, and adapter behavior. Cover lost acknowledgments, restart/reconnect, member removal/rejoin, changed handoff recipients, and permission revocation where affected. Run the repository's applicable checks; avoid tests that only mirror UI markup.
- [ ] For schema changes, supply migrations/backfills and test both a fresh database and upgrade fixtures. Preserve default privacy boundaries and inspect indexes/constraints. Plan backup, rollback or forward recovery before the target environment is changed.
- [ ] Validate desktop and shared web behavior, reconnect/reload, keyboard access, light/dark themes, and compact layout for affected flows. Preserve Electron URL and webPreferences protections.
- [ ] Review privacy-sensitive diffs for credential exposure, content logging, new PII fields, unauthorized sharing, and permission bypass through queued work, search, exports, or artifact URLs.
- [ ] Run the self-host first-run path with optional services absent. Missing integrations must not break onboarding or basic offline operation.
- [ ] Inspect staged diffs for secrets, private URLs, real user data, and unrelated changes before committing. Use synthetic fixtures.
- [ ] Record acceptance evidence and known limits in each PR. Apply migrations to the explicitly selected environment through the established release process; verify the deployed schema and application behavior afterward.

## Product decisions and experiments

These are choices to validate, not confirmed defects or prerequisites for every engineering task.

- [ ] Choose the first customer/workflow for the complete demonstration, such as brief → research → reviewed recommendation. Select connector and file-format priorities from that workflow.
- [ ] Define what teammates can share by default and what requires an explicit grant, including approval authority and personal versus shared connections.
- [ ] Decide task concurrency/resource limits and whether a bounded first-result trial fits the business model.
- [ ] Test whether users repeat the workflow and invite a collaborator to review a result. Use explicit, permission-scoped sharing; publication is never the default.
- [ ] Create a short demonstration with synthetic content showing a mid-run correction, specialist review, and delivered result. Measure understanding and usefulness through consented feedback before making growth claims.

The first release target is the Stage 3 end-to-end demonstration backed by reliable execution and permissions. Later work should follow the workflows users actually repeat, while retaining the complete checklist as the product backlog.
