# Hush teammate behavior and product gaps

Hush's largest opportunity is continuity: let an owner keep talking while work proceeds, make outcomes verifiable, and connect existing teammates to shared projects. The current workspace design supports that direction, but channel membership, task delegation, and durable knowledge still have narrower behavior than the interface may suggest.

This assessment covers Grok Bot and ChatGPT Dots against Hush at commit e013379 on 15 October 2026. Muse and external messaging integrations are outside this assessment. Priorities below are product judgments, not a claim that every competitor implements every recommended improvement.

Concurrent reply-thread work appeared in the working tree during the audit. Findings describe the committed baseline; that in-progress implementation has not been counted as released or validated. Source line numbers refer to the audited baseline and can move as that work continues.

Evidence has three different strengths. Hush findings come from current code and existing tests. Competitor capabilities are identified as documented behavior. One existing Grok conversation was inspected in the installed desktop app; new requests were blocked by refresh and subscription errors, so response timing, steering quality, and task accuracy were not tested live. The owner chose to continue with documentation and visible conversations. Private transcript content and screenshots are intentionally excluded from this public repository note.

**How the conversations differ**

In the inspected Grok conversation, the bot first acknowledged an assignment and described its next step, then sent findings, then asked a focused question through a native answer card. Later corrections produced revised recommendations. Brief replies and longer explanations both appeared. This shows a useful conversational sequence; it does not establish a universal response-length rule or how text was rendered while generating.

Grok documents sending instructions during active work, with direct messages taking priority over background work. It also documents explicit bot mentions, replies, and asynchronous handoffs in groups. The documentation does not establish token streaming, acknowledgment latency, update frequency, or the exact cancellation boundary of an in-flight tool. [Grok messaging](https://docs.x.ai/grok-bot/chat-and-collaboration)

Dots documents changing priorities in the same conversation while background agents work, visible delegated tasks, and follow-up instructions. It separates conversation history, persistent notes, and connected source material. Its documentation explicitly warns that completion of a run does not prove the requested result was achieved. These are documented capabilities, not a comparative quality benchmark. [Dots tasks and memory](https://learn.chatgpt.com/docs/dots/tasks-and-memory)

Hush already tells bots to write short, plain messages, keep one thought together, avoid headings, and put long material in a linked Space. Its executor buffers provider text, opens an empty typing block, and releases complete text at tool, model-step, or final boundaries. Several blocks can arrive during one run; the user does not necessarily wait for the whole task. The more significant constraint is that the owner cannot send a correction until the active run ends or is stopped. [Instructions](../../packages/core/src/instructions.ts), line 317; [delivery](../../packages/core/src/executor.ts), line 1404; [send guard](../../packages/core/src/chat.ts), line 581.

| Situation | Current Hush behavior | Better behavior to validate |
| --- | --- | --- |
| A short factual question | Normal model reply, delivered as complete text. | Answer directly; avoid a separate acknowledgment that adds no value. |
| A substantial assignment | Queued, Thinking, Typing, and tool activity; semantic acknowledgment depends on model behavior. | Briefly confirm the intended outcome and the next useful step before lengthy work. |
| The owner changes a requirement mid-task | Drafting is possible, but sending is blocked. | Accept the correction, show whether it changes active work or is queued, and confirm incorporation. |
| Work takes several minutes | Tool activity is visible; richer workflows exist for selected tasks. | Surface meaningful progress, blockers, and retry state; avoid repetitive narration of every click. |
| A question is necessary | Attended root bots can present a question; it ends the run. | Preserve the outstanding question and continue independent work where safe. |
| Work finishes | Result blocks and task status appear; generic completion has no goal-level check. | Return the artifact or evidence, the outcome, and any incomplete portion. |
| The user returns later | Saved chats, tasks, and selected attention notices exist. | Make unfinished work, decisions, failures, and new deliverables immediately discoverable. |

A proposed exchange, not a competitor quotation:

> Owner: Compare three scheduling tools and prepare a recommendation.
>
> Teammate: I'll compare setup effort, pricing, and team features, then save the recommendation.
>
> Owner, while work continues: Focus on teams under ten people.
>
> Teammate: Updated the comparison to small teams. I'll use their entry-level team plans.
>
> Teammate: The comparison is ready. Tool B fits the requirements best. Here is the document; one price still needs confirmation.

The acknowledgment must reflect accepted work, and the correction acknowledgment must reflect actual execution state. Simulated typing delays and canned progress should not substitute for these guarantees.

**Highest priority gaps**

| Gap | Current state and evidence | Concrete improvement |
| --- | --- | --- |
| Follow-up messages during active work | Absent. The composer checks that no run is active, and the server rejects concurrent sends. The queued run state is not a queue of owner follow-ups. [Composer](../../apps/web/src/MessageComposer.tsx), line 90; [core](../../packages/core/src/chat.ts), line 581. | Add an ordered, persisted follow-up path with explicit steer, queue, and cancel semantics. Avoid blindly starting a competing computer action. |
| Reliable stopping and resuming | Partial. Stop aborts the run and children, but waits at most five seconds for acknowledgment. The UI discards Stop RPC errors. There is no resumable pause or atomic interrupt-and-replace operation. [Executor](../../packages/core/src/executor.ts), line 2006; [Home](../../apps/web/src/screens/Home.tsx), line 1540. | Show Stop requested versus Stopped, preserve partial results, expose failures, and resume from an explicit task checkpoint where supported. |
| Safe retries after uncertain delivery | Partial. Server nonce deduplication exists; ordinary composer retries generate a new nonce after restoring the draft. A request accepted before its response is lost can be submitted again later as new work. Specialized setup/sign-in paths preserve nonces. [Home](../../apps/web/src/screens/Home.tsx), lines 1378 and 1404; [deduplication](../../packages/core/src/chat.ts), line 528. | Preserve the original pending message identity until acceptance or rejection is resolved. |
| Verified task outcomes | Partial. Generic model execution stops at a step budget and emits ordinary done; normal termination becomes done regardless of whether the goal was achieved. An empty result can receive a Done fallback. Coding and SEO have dedicated checks. [Runtime](../../packages/adapters/src/model-runtime.ts), lines 52 and 121; [executor](../../packages/core/src/executor.ts), lines 1493 and 1981. | Separate achieved, awaiting input, incomplete, budget exhausted, cancelled, and failed. Attach evidence appropriate to the task before presenting success. |
| Durable conversation continuity | Partial. Ordinary runs replay all earlier non-silent history without a visible compaction budget or durable summary in this path. Generic tool and image blocks are excluded from serialized history. [History](../../packages/core/src/executor.ts), line 423; [serialization](../../packages/core/src/chat.ts), line 180. | Add bounded context selection, task summaries, source references, and artifact recall. Preserve work decisions without accumulating prohibited personal profiles. |
| Real input attachments | Limited. The composer imports small UTF-8 text, Markdown, CSV, or JSON files into the draft, capped at 16 KiB and 4,000 characters. No PDF, Office, image, or arbitrary binary attachment path exists in the audited chat send contract. [Import](../../apps/web/src/lib/composer-text-file.ts), line 8; [send input](../../packages/contracts/src/chat.ts), line 712. | Add owned file ingestion and extraction so users can hand over the actual document or screenshot. Make retention and access explicit. |
| Downloadable deliverables | Limited. Saved Markdown pages have chat previews; explicitly shared computer screenshots have image previews. A generated filesystem file receives a text receipt, not a generic downloadable attachment. [Document preview](../../apps/web/src/ChatDocumentPreview.tsx), line 78; [screenshot preview](../../apps/web/src/ChatImage.tsx), line 90; [file tool](../../packages/core/src/computer-tools.ts), line 389. | Return owned, downloadable PDF, spreadsheet, slide, image, or code artifacts with previews and links to the task that produced them. File creation alone is not delivery. |
| Bots working inside channels | Missing. Channels persist permission-checked human messages; selected bots are metadata only. [Core](../../packages/core/src/channels.ts), lines 109 and 218; [contract](../../packages/contracts/src/channels.ts), line 64. | Explicitly assign work to a bot with scoped channel context, a responsible owner, results, and decisions. Membership must not grant access to private bot chats or computers. |
| Handoffs to existing specialists | Partial. Delegate creates a child of the current bot, waits, and returns final prose. Its input has no target specialist. Children inherit the parent's settings and cannot delegate further. [Delegate](../../packages/core/src/delegate-tool.ts), lines 19 and 122; [inheritance](../../packages/core/src/services.ts), line 270. | Permit scoped handoffs to existing specialists and visible return of artifacts, with loop prevention and clear responsibility. Preserve the working child-task capability. |
| Task cleanup | Missing for the current session limit. Creating a task counts all children toward a limit of 20; the current bot RPC has no archive/delete operation. Finished sessions can consume the cap. [Limit](../../packages/contracts/src/domain.ts), line 11; [count](../../packages/core/src/services.ts), line 267; [RPC](../../packages/contracts/src/rpc.ts), line 227. | Add archive/restore and clear active-versus-retained limits. Keep results accessible after archiving. |
| Shared execution and documents for people | Partial. Team membership does not confer bot access. Spaces are shared among one account's bots; joined teammates cannot access the owner's library. [Team contract](../../packages/contracts/src/teams.ts), line 7; [Spaces gate](../../packages/core/src/spaces.ts), line 104. | Design explicit shared bot, task, document, and approval permissions using opaque membership identities. Preserve private conversations and personal connector boundaries. |

Grok documents shared Team Bots with team memory and private per-person conversations. That establishes a competitive expectation for intentional sharing, rather than implicit access through a workspace-looking shell. [Grok Team Bots](https://docs.x.ai/grok-bot/team-bots)

**Improvements that make the daily experience stronger**

| Area | Current state and evidence | Improvement |
| --- | --- | --- |
| Progress and failure recovery | Activity labels and tool events exist. Retry metadata is stored, but no corresponding user-facing reader was found. Generic failures say Something went wrong; restart reconciliation cancels stranded runs. [ChatThread](../../apps/web/src/ChatThread.tsx), lines 132 and 409; [retry state](../../apps/web/src/lib/workspace-store.ts), line 366; [reconciliation](../../packages/core/src/chat.ts), line 700. | Explain retrying, blocked, or disconnected states; provide a safe Continue/Retry route using retained task state. |
| Completion notifications | Opt-in notices exist for questions, sign-in waits, reviews, and CMO attention. Generic success/failure is not notified in the inspected completion handler. [Home](../../apps/web/src/screens/Home.tsx), lines 444 and 504; [policy](../../apps/web/src/lib/notify.ts), line 9. | Add private, opt-in completion/failure notices and a persistent attention list, with quiet hours and content-free notifications. |
| Clarification while doing useful work | Native questions are real, but limited to attended root bots; asking ends the current run. Task sessions and scheduled runs lack that question tool. [Eligibility](../../packages/core/src/executor.ts), line 491; [question handler](../../packages/core/src/executor.ts), line 1100. | Let a task record what is blocked, escalate to its owner, and continue independent work when permitted. |
| Inspectable work memory | Spaces and owner rules exist. There is no dedicated inspect/edit/forget work-memory API or conflict/supersession record. Generic bot page writes may omit a revision. [Instructions](../../packages/core/src/instructions.ts), line 162; [page writes](../../packages/core/src/space-tools.ts), line 327; [rules](../../packages/contracts/src/rules.ts), line 4. | Show durable work preferences and decisions, their sources, corrections, and scope. Require safe updates when several bots edit shared notes. |
| Search across work | The workspace command palette searches bot/command labels; page search is separate. Conversations, channel messages, and approval history are not in that index. [Palette](../../apps/web/src/CommandPalette.tsx), line 18; [commands](../../apps/web/src/lib/workspace/commands.ts), line 31. | Search messages, artifacts, decisions, and tasks with permission checks and a jump to source. |
| Flexible recurring work | Schedules support selected days, one daily time, timezone, run-now, enable/disable, and recorded outcomes. No general event trigger, dependency chain, or arbitrary interval is exposed. [Schedule contract](../../packages/contracts/src/schedules.ts), lines 72 and 98; [execution](../../packages/core/src/schedules.ts), line 519. | Add only the event triggers needed by the first target workflow, then a clear save-this-process-as-a-routine path. |
| Useful API connections | Real adapters include publishing, analytics, social, and GitHub integrations. Some provider enum values are reserved; browser destinations are not API connectors. [Registry](../../packages/adapters/src/connection-runtime.ts), line 285; [destinations](../../packages/contracts/src/computer-apps.ts), line 4. | Clearly distinguish browser sign-in from an API connection. Add a small set of dependable connectors for the chosen customer workflow before expanding the catalog. |
| Channel lifecycle | Creation and messages exist; no member-edit, rename, archive, delete, or channel-thread endpoints appear in the contract. [Channel contract](../../packages/contracts/src/channels.ts), line 64. | Make rooms manageable over time and attach decisions to the task or result they concern. |
| Replies linked to a specific result | The committed baseline has child task sessions, but no source-message thread field or frontend reply action. Separate reply-thread changes are in progress and need their own verification. Channel messages still lack a reply reference. [Message shape](../../packages/contracts/src/channels.ts), line 33; [session creation](../../packages/core/src/services.ts), line 243. | Keep feedback attached to the exact result, preserve that context for the bot, and distinguish a reply thread from a separate assignment. |
| Document history | Spaces offer editable Markdown, latest-revision checks and autosave, but no revision history/restore or human-team authorship contract. [Pages](../../packages/contracts/src/spaces.ts), line 46; [editor](../../apps/web/src/SpacesView.tsx), line 405. | Allow review of changes and recovery of a prior version, especially for shared bot edits. |
| Voice | On-device dictation, explicit text submission and local read-aloud exist. This is not a continuous audio conversation and depends on installed local recognition/voices. [Speech](../../apps/web/src/lib/local-speech.ts), lines 50 and 160; [dialog](../../apps/web/src/ComposerVoiceDialog.tsx), line 196. | Improve capability discovery first; consider genuine voice interaction only behind an optional privacy-compatible adapter. |
| First useful result | Anonymous setup, account backup, exploration and a default assistant exist. Sending and computer work require active coverage. Guided CMO setup is stronger than the generic say-hello entry. [Setup](../../apps/web/src/screens/QuickSetup.tsx), line 129; [entitlements](../../packages/core/src/entitlements.ts), line 56. | Offer a concrete first assignment with clear inputs and a reviewable result. A bounded trial is a business-model experiment, not a technical prerequisite. |
| Export and deletion | Individual copying and account-number backup exist. No product flow for workspace/conversation export or account/bot deletion appears in the current RPC/UI. [RPC](../../packages/contracts/src/rpc.ts), lines 175 and 227; [documented limit](../connections.md), line 31. | Add portable export, explicit retention, recoverable organization, and deliberate deletion. This directly supports Hush's ownership promise. |

Grok documents notification controls for completed work and questions, previewable result cards, and scheduled or event-triggered routines. These are useful reference behaviors, not evidence that Hush lacks all notifications, documents, or schedules. [Notifications](https://docs.x.ai/grok-bot/settings-and-notifications), [results](https://docs.x.ai/grok-bot/files-and-results), [routines](https://docs.x.ai/grok-bot/skills-routines-and-automations)

**Existing strengths to preserve**

Hush already has durable chat, complete-message delivery, task sessions, child delegation, live tool activity, structured questions and reviews, private sign-in, a computer viewer and takeover, editable Spaces, schedules, connection-specific grants, public/private channel permissions, and opt-in notifications. The current work should connect and strengthen these capabilities. A redesign that replaces them with decorative status indicators would lose useful behavior.

The ownership model remains a constraint on every proposed feature: anonymous accounts, no PII schema, no telemetry, optional provider-neutral adapters, and self-host operation. Work memory should record project decisions and permitted preferences rather than inventing a personal profile. Team permissions must use existing opaque membership identities. Conversational preferences must not replace enforced action permissions. [Vision](../../VISION.md), [repository instructions](../../AGENTS.md)

**A practical order of work**

1. Fix send identity, Stop acknowledgment, incomplete outcomes, and the task-session cap. These are reliability foundations.
2. Add follow-ups and active-work steering, with truthful status and completion notices.
3. Add real input attachments and downloadable results, then make one channel workflow real: a brief, an assigned specialist, a scoped handoff, an artifact, and a review. Add shared permissions alongside execution.
4. Strengthen context selection, work-memory corrections, artifact recall, search, export, and revision recovery.
5. Expand event triggers, connectors, voice, and onboarding experiments around the workflow users actually repeat.

**What remains to be measured**

A live comparison needs the same synthetic tasks, equivalent permissions and clear acceptance criteria. The current evidence cannot establish which model is smarter, faster, more accurate, more concise, or more consistent.

| Trial | What would count as useful evidence |
| --- | --- |
| One simple question | Correct answer, suitable length, and time to useful content without unnecessary ceremony. |
| Research and a mid-run correction | Correction accepted while active, acknowledged, and reflected in the deliverable without repeating completed work. |
| A second independent request | Clear separation or queueing, no accidental replacement of the first assignment, and discoverable results. |
| A missing requirement | A focused question, preserved task state, and useful independent progress where possible. |
| A stopped or failed tool | Accurate stopped/failed state, no claim of success, preserved partial work, and safe recovery. |
| A lost response to an accepted send | One accepted task after retry, with no duplicated side effect. |
| A specialist review | Named responsibility, evidence passed with the result, no duplicate work, and a clear return to the owner. |
| Return after a long conversation | Correct retrieval of current decisions, acknowledgment of superseded facts, and usable source/artifact links. |

Use consented test sessions and manual or local test records rather than introducing product telemetry. Compare completed outcomes, owner interventions, corrections, and elapsed time across repeated tasks. Keep competitor observations distinct from advertised capabilities.
