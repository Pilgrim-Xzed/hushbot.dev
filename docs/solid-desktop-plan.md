# Solid desktop rewrite: implementation plan

Branch `solid-desktop`, October 2026. The study behind this plan is in
`docs/research/opencode-desktop-study.md` (how OpenCode's desktop app stays fast) and
`docs/research/hush-solid-migration-baseline.md` (where hush stands, gap by gap). This file is the
shared specification every engineer on the rewrite codes against. When it and the code disagree,
fix one of them in the same change.

## 1. Goals and decisions

- Rewrite `apps/web` in SolidJS 1.9 with the **same DOM contract** (tags, classes, `data-*`,
  `aria-*`, ids, the five `<html>` hooks), so the 38 stylesheets and the visual design stay as
  they are. Colors come only from `apps/web/src/tokens.css`.
- Revamp streaming and the bot runtime on OpenCode's mechanics while keeping hush's durable,
  gap-free per-bot `seq` log, idempotent sends and privacy rules.
- Decisions taken by the owner:
  1. **Bundled renderer, served under the real app origin.** The desktop app ships the built web
     app and serves its static files itself; API paths pass through to the hosted API, so the
     `__Host-` cookies, the request guard and `/rpc` stay untouched.
  2. **First-party update feed**: the desktop app checks `https://<app host>/desktop/updates/`,
     never GitHub (AGENTS.md invariant 4).
  3. **Sub-sessions both ways**: one account-wide multiplexed event stream (parent and task
     sessions stream live, keyed stores) and a `delegate` tool a bot can use to spawn, await and
     cancel a sub task.
  4. Local checkpoint commits on `solid-desktop`; nothing is pushed without the owner.

Non-negotiable rules for everyone (from `AGENTS.md`): no PII, no content in logs, no console
output outside bootstrap, no analytics or third-party calls, `"type": "module"`, strict TS with
`verbatimModuleSyntax`, top-level `import type`, named exports only, tests deterministic and
offline, every visible word is UI (keep copy minimal). Only the Wave 0 engineer runs
`pnpm install`; add a dependency by asking the coordinator.

## 2. The contract (done, `packages/contracts/src/chat.ts`, `rpc.ts`)

### Blocks

A bot reply is an ordered list of blocks written as the model works:

| Block | Fields | Notes |
|---|---|---|
| `text` | `id?`, `text`, `status?: "streaming" \| "done"` | `status: "streaming"` only on the in-memory copy of a running reply |
| `tool` | `id`, `name`, `callId`, `status: running \| complete \| error \| stopped`, `durationMs?` | names and timing only, never arguments or results |
| `steps` | legacy | written by earlier versions; render as today, never write again |
| `image` | `id?`, `imageId`, ... | shared screenshots, appended at the end |

`id` (`BlockId`) is a per-message block id (`randomUUID()`), used to address live updates.
Older stored messages have blocks without ids; the client must tolerate that.

### Durable events (`BotEventSchema`, stored, per-bot `seq`)

`run.started`, `message.created {message}` (a user message, **or the bot's reply shell with
empty blocks when its run claims it**), `message.updated {message}` (the reply as settled),
`run.completed | run.failed | run.cancelled`, `computer.status`, `computer.control`,
`computer.action` (transient, pruned at settle), `space.changed`. The old `progress`,
`tool.called`, `tool.completed` and `heartbeat` events are gone; stored rows of those types
must be **dropped on read** (the server filters with `BotEventSchema.safeParse`).

### Live events (`LiveEventSchema`, never stored, no seq)

- `run.live {runId, message}`: the whole running reply so far. Sent to every new subscriber for
  every run in progress, and returned by `chat.get` as `live`.
- `block.updated {runId, messageId, block}`: a block created or finished; replaces the client's
  copy of that block (including any streamed text).
- `block.delta {runId, messageId, blockId, delta}`: text to append to a streaming block.
  (Superseded 2026-10-14: no server sends it; a reply's words go out whole when the block
  closes. See `docs/DESIGN.md`, Conversation, and `docs/research/muse-study.md`.)
- `run.retry {runId, attempt, nextAt}`: the model call failed before producing output and will
  be retried.

Healing rule: a client that missed live events is made whole by the next `run.live` (on
reconnect) or `block.updated` (at the block boundary), and finally by the durable
`message.updated`. Deltas are best effort by design; nothing durable depends on them.

### The stream (`events.subscribe({cursors})` → `StreamFrameSchema`)

One stream per account. Frames: `connected` (always first), `heartbeat`, `event {botId, event}`
(durable, replayed from each bot's cursor), `live {botId, event}`, `bot {bot}` (a bot created or
changed). `cursors` is `{[botId]: highest seq applied}`; absent bots get no replay. The old
`chat.subscribe` is gone. `chat.get` now returns `{messages, cursor, run, live}` with
`cursor = latestSeq` (never 0).

## 3. Server (packages/core, packages/adapters, packages/db, apps/api)

Owner: the server engineer. Files: `packages/core/src/{events,chat,executor,agent,memory,index}.ts`,
new `packages/core/src/{live-runs,delegate-tool}.ts`, `packages/adapters/src/{model-runtime,scripted-runtime}.ts`,
`packages/db/src/repos.ts`, `apps/api/src/{router,app}.ts`, and all their tests. Keep every
existing test that still describes wanted behavior; rewrite the ones about removed events.

1. **`LiveRuns`** (`live-runs.ts`): in-memory `botId → {runId, message}` with `get`, `set`,
   `delete`, `listFor(botIds)`. The executor keeps the running reply here; `chat.get` and the
   stream read it. Process-local by design (one API process; see baseline §4.1 G19).
2. **`BotEvents`** (`events.ts`): keep `append` (durable, persisted then fanned out) and add
   `publishLive(botId, event: LiveEvent)` (fan out only), `publishBot(bot: Bot)`, and
   `subscribeAccount(userId, listener: (frame: StreamFrame) => void): () => void`. Resolve a
   bot's owner through a cached `ownerOf(botId)` (`repos.bots.findById`, cache filled on
   `publishBot` and on subscribe). The existing per-bot `subscribe` may stay for internal use.
3. **`followAccountEvents(events, liveRuns, repos, userId, cursors, signal, heartbeatMs)`**: an
   async generator of `StreamFrame`. Order: subscribe to the account **before** reading, yield
   `connected`, replay `listSince(cursor)` per bot in `cursors` (only bots the user owns; drop
   stored events that fail `BotEventSchema.safeParse`; dedupe by a per-bot high-water mark),
   yield `run.live` for every active run of the user's bots, then tail. The tail queue is
   **bounded** (1024 frames): on overflow end the generator (the client resubscribes with its
   cursors and is healed by replay plus `run.live`). Heartbeat after 15 s of silence. Keep the
   session watch (`watchSession`) in the router exactly as the old `chat.subscribe` did.
4. **`chat.get`**: `cursor = latestSeq` always (fixes the cursor-0 replay), `live = liveRuns.get`.
   Fix the nonce-heal path in `enqueueUserMessage`: check `findActiveByBot` before recreating a
   run (baseline G11/R12).
5. **Runtime events** (`agent.ts`): add `{type: "step.finished"}` (the model finished a step:
   close the current text block) and `retryable?: boolean` on `{type: "error"}`. The AI SDK
   adapter emits `step.finished` on `finish-step` instead of inserting `"\n\n"` separators, sets
   `maxRetries: 0`, and maps `APICallError.isRetryable` (and HTTP 429/5xx) to `retryable: true`
   by yielding the error event rather than throwing. The scripted runtime emits `step.finished`
   before each tool call it makes and at the end.
6. **Executor** (`executor.ts`), the heart of the change:
   - At claim (under the lock): append the reply shell `{role: "bot", blocks: [], runId,
     inference}` with `messages.append`, emit durable `message.created`, put it in `LiveRuns`.
   - Text deltas: ensure a current text block (`{kind: "text", id, text: "", status:
     "streaming"}` appended to the live message, `publishLive block.updated`), append to its text
     in memory, and coalesce deltas with the existing 50 ms flusher into `publishLive block.delta`.
     **Never persist deltas.** (Superseded 2026-10-14: the block is announced empty and its
     words are published once, when it closes; no deltas at all.)
   - `tool.called`: close the open text block (status `done`, `messages.update`, `publishLive
     block.updated` with the full block), append `{kind: "tool", id, name, callId, status:
     "running"}` (persist + live). `tool.completed`: update that block's status and
     `durationMs` (persist + live). `step.finished`: close the open text block.
   - Finalize (single-shot, in a region a second `stop` cannot interrupt): close the open block,
     mark running tools `stopped`, append image blocks, if the reply has no blocks on `done`
     add `{kind: "text", text: "Done."}`, `messages.update`, durable `message.updated`, run row,
     terminal `run.*`, `LiveRuns.delete`, `pruneTransient`. On cancel or failure keep the partial
     blocks (that is the point of persisting at boundaries).
   - `messages.update(message)` is a new `MessageRepo` method (memory and Prisma); blocks are a
     JSON column, so no migration.
   - Retry: when the runtime reports a `retryable` error **before any block exists**, publish
     `run.retry` and retry after 1 s, 2 s, 4 s (jittered), at most 3 attempts; otherwise fail as
     today. Status is live only.
   - `stop(botId)`: abort, then stop every delegated child of that run (below), then wait as
     today.
7. **Delegate tool** (`delegate-tool.ts`): `delegate({task, name?})`, offered only to bots
   without `parentBotId` (depth 1; `createBotSession` already refuses deeper). It creates a task
   session with `createBotSession` (name `DEFAULT_TASK_SESSION_NAME`, the first message names
   it), publishes the new bot (`publishBot`), enqueues the task as the child's user message,
   starts the child's run and awaits `executor.wait(childRunId)` racing the parent's abort.
   Result: the text of the child's final reply wrapped as
   `<task id="<childBotId>" state="completed">…</task>`; a failed or cancelled child is a tool
   error carrying the child's run error. The executor records `childBotId` per parent run so
   `stop` and finalize cascade. A Confidential parent's child runs on `privateRuntime` as any
   Confidential bot does. Add it to `agentInstructions` briefly ("delegate a self-contained task
   to a sub task and wait for its result") and to `TOOL_LABELS` ("Delegate").
8. **Router/app**: replace `chat.subscribe` with `events.subscribe` (session watch kept), pass
   `live` from `chat.get`, publish `bot` frames from `bots.create`, `bots.createSession`,
   `bots.workspaceAssistant`. Remove `emitTextProgress` (text streams live now). Add
   `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no` on the stream response.
   Keep `chat.previews` (the pet uses it).

As built (deviations from the text above, kept on purpose): `pruneTransient` runs before the
terminal event; `getChat` takes `ChatDeps & { liveRuns }`; `createBotEvents(repo, bots?)` exposes
`ownerOf`; `progressFlushMs` became `deltaFlushMs`; a runtime's `done.text` is used only when
nothing was streamed; a text block opens only once non-whitespace prose arrives; the live copy
holds exactly the deltas already published; scheduled (unattended) runs are not offered
`delegate`; the reply shell stays even when a run fails with no blocks.

Tests that must exist (deterministic, memory repos, scripted runtimes): block order
text→tool→text→image; deltas are never in the event log; `run.live` on subscribe mid-run;
reconnect with cursors replays only newer durable events; a stored legacy `progress` row is
dropped; `chat.get` cursor equals latestSeq and carries `live`; cancel cascades to a delegated
child and the child's failure becomes a parent tool error; a child cannot delegate; retry
publishes `run.retry` then succeeds; bounded queue ends the stream; another user's bot never
appears on the stream.

## 4. Client (apps/web)

### 4.1 Wave 0 (done by the foundation engineer)

Solid toolchain (`solid-js 1.9.15`, `vite-plugin-solid 2.11.14`, `@solidjs/testing-library
0.8.10`), `src/lib/solid/*` primitives (`createExternalStore`, `createMediaQuery`,
`createDocumentVisibility`, `createEventListener`, `createModalDialog`, `createOutsidePointer`,
`Keyed`, `restartAnimation`), `src/test-setup.ts`, `src/test-solid.tsx` (`renderWithProps`),
ported hook libs, `src/icons.tsx` (`ComputerGlyph`), `src/lib/types.ts`, the appearance preload
`public/hush-appearance.js`, dead code removed. Read `src/lib/solid/index.ts` before writing a
component.

### 4.2 Store and stream (`src/lib/workspace-store.ts`, `src/lib/stream/*`)

Owner: the client-store engineer. Replaces `lib/chat-store.ts` and `lib/chat-subscription.ts`
(delete them with their tests once the new modules' tests cover the same behavior; the pure
computer-state helpers move to `src/lib/chat-state.ts` with their tests).

```ts
// src/lib/workspace-store.ts
export type BotChat = {
  loaded: boolean;              // chat.get applied
  cursor: number;               // highest durable seq applied for this bot
  messages: Message[];          // ascending seq; upsert by id with reconcile
  run: Run | null;              // latest run known
  live: LiveRun | null;         // the running reply; its message supersedes the same id in `messages`
  retry: { attempt: number; nextAt: string } | null;
  computer: ComputerState | null; progress: BootProgress | null;
  control: ComputerControl; pointer: ComputerPointer | null;
  local: LocalSurfaceState;     // as today
};
export type WorkspaceState = {
  bots: Record<string, Bot>;
  chats: Record<string, BotChat>;
  connected: boolean;
};
export function createWorkspaceStore(): {
  state: Store<WorkspaceState>;
  apply(frames: readonly StreamFrame[]): void;      // one batch() per call
  setBots(bots: readonly Bot[]): void;              // reconcile by id
  loadChat(botId: string, snapshot: ChatGetOutput): void; // merge rule below
  evict(botId: string): void;
};
```

Rules (from OpenCode, baseline §2.4): every write is keyed by bot, message and block id;
durable events are accepted only when `event.seq > chats[botId].cursor`; `block.delta` appends
in place (`produce`) to the block's `text` on `live.message`; `block.updated` reconciles that one
block by id; `run.live` replaces `live`; `message.updated` upserts into `messages`; a terminal
`run.*` clears `live` and `retry`. `loadChat` merges a snapshot taken at `cursor` with what the
stream already applied: fetched messages replace same-id entries, entries the stream added with
`seq` above the snapshot's highest message seq are kept, and a fetched `live` never overwrites a
newer streamed one (compare total text length as the prefix rule). Unknown bots get a chat
record on first event; an event whose `live.message.id` is unknown is still applied (the live
copy is self-contained).

```ts
// src/lib/stream/ingest.ts  (pure, tested like OpenCode's server-sdk.test.ts)
export function coalesce(queue: StreamFrame[], frame: StreamFrame): void;
//   adjacent block.delta with the same {botId, messageId, blockId} concatenate;
//   adjacent block.updated / run.live with the same key: the later replaces the earlier;
//   never reorders; everything else appends.
export function createIngest(apply: (frames: StreamFrame[]) => void, options?: { flushMs?: number; schedule?: (fn: () => void) => void }): { push(frame: StreamFrame): void; flush(): void; dispose(): void };
//   double-buffered queue flushed at most every 16 ms (rAF when available, setTimeout otherwise)

// src/lib/stream/connection.ts
export type SubscribeStream = (input: { cursors: StreamCursors }, options: { signal: AbortSignal }) => Promise<AsyncIterable<StreamFrame>>;
export function connectAccountStream(options: {
  cursors: () => StreamCursors;        // read fresh on every (re)subscribe
  onFrame: (frame: StreamFrame) => void;
  onConnected?: () => void;
  onFatal?: () => void;                // UNAUTHORIZED/FORBIDDEN/NOT_FOUND, after reportUnauthorized
  subscribe: SubscribeStream;
  signal: AbortSignal;
}): Promise<void>;
//   45 s idle watchdog, backoff 250 ms → 5 s with jitter, pause on `pagehide`, resume on `pageshow`
```

### 4.3 UI batches (same DOM, same props)

Port each component 1:1: `className` → `class`, `htmlFor` → `for`, `.map` → `<For>`/`<Index>`,
`key` remounts → `<Keyed>`/`<Show keyed>`, `onChange` on text inputs → `onInput`, `useId` →
`createUniqueId`, `useSyncExternalStore` → `createExternalStore`, `useLayoutEffect` →
`createRenderEffect`/`onMount`, portals → `<Portal>`, SVG attributes kebab-case, `style` objects
with CSS names and px units, `event.target.value` → `event.currentTarget.value`, no props
destructuring (`props.x`, `splitProps`, `mergeProps`), effects with `on(...)` wherever a
`biome-ignore useExhaustiveDependencies` existed. Pitfalls with line references:
`docs/research/hush-solid-migration-baseline.md` §1.6 and §8 of the inventory. Keep every test
file for your batch, translated with `@solidjs/testing-library` (`render(() => <X/>)`,
`renderWithProps` for the old `rerender`, `fireEvent.input` for text inputs, no `act`).

| Batch | Files owned (`apps/web/src/`) | Tests owned |
|---|---|---|
| A entrance | `Brand`, `ThemeToggle`, `SetupChrome`, `AuthEntrance`, `Choice`, `PlanPicker`, `ComputerPicker`, `screens/{Welcome,Offline,AccessCode,Login,Resume,Reveal,AcceptInvite,Pricing,QuickSetup,CreateBot}` | `smoke`, `reveal`, `pricing`, `quick-setup`, `create-bot` |
| B chat | `ChatThread`, `ChatImage`, `Shield`, `ChatWallpaper`, `MessageComposer`, `ComposerAddMenu`, `ComposerVoiceDialog` | `ChatThread`, `chat-thread`, `chat-stream-rendering`, `ChatImage`, `message-composer`, `composer-add-menu`, `composer-voice-dialog`, `shield` |
| C computer | `ComputerPanel` (+`ComputerScreen`, `ComputerResizeHandle`), `ComputerBoot`, `BotStatusViewer` | `computer-panel`, `BotStatusViewer` |
| D sidebar | `BotChatItem`, `BotSessions`, `BotViewTabs`, `WorkspaceRail`, `WorkspaceAssistant`, `WorkspaceBar`, `CommandPalette`, `Dashboard`, `AgentPanel`, `ConnectApps`, `CardBotAvatars` | `bot-chat-item-menu`, `bot-chat-accessibility`, `command-palette`, `dashboard`, `agent-panel`, `connect-apps` |
| E areas I | `SpacesView`, `SkillsView` | `spaces-view`, `skills-view` |
| F areas II | `ScheduleView`, `TeamView`, `SettingsView`, `WorkspaceMailbox`, `AgentResources`, `AgentCardsPanel`, `ComputerAccount` | `schedule-view`, `team-view`, `settings-view`, `workspace-mailbox`, `agent-resources`, `computer-account` |
| G pet | `Pet`, `PetMascot` | `pet`, `pet-mascot` |
| H integration (after all) | `screens/Home` (split into `lib/workspace/*` controllers + `WorkspaceSidebar`, `WorkspaceStage`, `ChatTopbar`, `SidebarResizeHandle`), `App`, `main` | `home*`, `access-flow`, `invite-flow` |

Batch-specific notes:

- **B.** `ChatThread` takes `chat: BotChat` (not the old `ChatState`) and renders, per message,
  `live.message` when its id matches; blocks in order: `text` through `Markdown`, or
  `MarkdownStream` (`live` when `status === "streaming"`); consecutive `tool` blocks grouped into
  the existing "Activity" disclosure (same markup and classes as the `steps` block today, which
  must still render for old messages); `image` as today. The streaming reply shows the live text
  with the existing working indicator until the first block arrives. Keep the stick-to-bottom
  behavior, add a 250 ms user-gesture gate (a user scroll within 250 ms of a programmatic scroll
  is still a user scroll) and never re-measure on computer-only updates (the existing test).
  `MessageComposer` keeps its props; "sending while a run is active" stays disabled for now.
- **D.** `WorkspaceBar` gains `update: UpdateState | null` and `onInstallUpdate` props (section
  5.3): a quiet pill labelled "Restart to update" with `-webkit-app-region: no-drag`, shown only
  when `update.status` is `ready` or `installing`. `BotChatItem` derives status from `run` and
  `live` (busy when `live` is set or `run.status` is active) and must not use removed events.
- **F.** `SettingsView` gains an "Updates" tab/section driven by props: `update: UpdateState |
  null`, `onCheckForUpdates`, `onInstallUpdate`, `whatsNew: WhatsNew | null` (a short list, cap
  5, plain text), `releaseNotesEnabled`/`onToggleReleaseNotes`. Shown only when `update` is not
  null (the web build outside the desktop shows nothing).
- **A.** `screens/Offline` gains optional `update`/`onCheckForUpdates` props so a broken build
  can still update itself.
- **G.** The pet keeps polling `chat.previews` (unchanged RPC) and reads status from `run` and
  the preview; port only.
- **H.** Hold each open bot's state in the workspace store; expose per-field memos to children;
  one `connectAccountStream` for the signed-in session, started after the first frame
  (`requestAnimationFrame` then `setTimeout(0)`); `chat.get` on opening a bot (stale-while-
  revalidate: show what the store has, then merge); drafts per bot in a store outside the chat
  state; the chat-session controller is the only place that opens or evicts chats; stop the
  preview polling in `Home` (the stream carries everything); keep the pet's deep-link intents.
  Delegated sub tasks appear in the sidebar from `bot` frames and show live progress.

## 5. Desktop (apps/desktop, apps/api desktop-updates, CI)

Owner: the desktop engineer (everything under `apps/desktop`, `.github/workflows/*`,
`apps/desktop/CHANGELOG.md`, `apps/web/src/lib/desktop.ts`); the API engineer owns
`apps/api/src/desktop-updates.ts` and its test.

### 5.1 Bundled renderer under the app origin

- `apps/web` builds to `apps/web/dist`; the desktop build copies it to `apps/desktop/dist/renderer`
  (`scripts/copy-renderer.mjs`, run after `tsc`), and electron-builder packages `dist/**`.
- When packaged (or `HUSH_DESKTOP_BUNDLED=1` in development, against `http://127.0.0.1:5175`),
  the main window's session registers `protocol.handle("https" | "http")` for the app origin
  only: `GET` of `/`, `/index.html`, `/hush-appearance.js` and `/assets/*` are served from the
  bundle (path-traversal guarded, correct `content-type`, `index.html` for any other navigation
  path since the app routes by fragment); **everything else, and every other origin, passes
  through** with `session.fetch(request, { bypassCustomProtocolHandlers: true })` so cookies,
  `POST /rpc/*`, SSE and the MJPEG frame stream flow unchanged. Pure path classification lives in
  `renderer-policy.ts` with tests. Add a strict CSP header on the served `index.html`
  (`default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self'
  'unsafe-inline'; font-src 'self'; script-src 'self'; media-src 'self' blob:`; verify the
  app's needs, e.g. the voice dialog).
- First paint: windows are created `show: false` and shown on `ready-to-show` (with a 3 s
  fallback), on the `--paper` background for the **persisted last theme** (`appearance.json` in
  userData, written when the renderer reports its theme through a validated IPC that accepts only
  `light`/`dark`), falling back to the OS scheme.
- Keep the `web-contents-created` origin lock, `isAllowedUrl`, the pet and its preload exactly.
  Add deny-by-default `setPermissionRequestHandler`/`setPermissionCheckHandler` (allow
  `clipboard-sanitized-write`, `notifications`, and `media` (microphone) for the app origin
  only, since the composer has dictation).
- Offline launch: the bundle loads from disk and the web app's own Offline screen handles the
  rest; add a `did-fail-load` handler that reloads on `powerMonitor` `resume` and window focus.

### 5.2 Updater

- `electron-updater` (`6.8.9`, exact) with the **generic** provider: `url = hushUpdateUrl` baked
  into `package.json` at packaging (`-c.extraMetadata.hushUpdateUrl=https://<app host>/desktop/updates`,
  only for release builds; development builds and builds without it have the updater disabled).
  `autoDownload = false`, `autoInstallOnAppQuit = false`, `allowPrerelease = false`,
  `allowDowngrade = false` (set after `channel = "latest"`), `logger = null`, and
  `requestHeaders = { "x-user-staging-id": "0" }` plus a pre-seeded constant `.updaterId` so no
  per-install id leaves the machine (verify on the wire in a test with a local feed server).
- `updater-controller.ts`: a pure state machine ported from OpenCode's
  (`packages/desktop/src/main/updater-controller.ts` in the clone) with an injected backend:
  states `disabled | idle | checking | downloading | ready | up-to-date | installing | error`;
  `check()` coalesces concurrent calls and downloads right after a positive check (the UI learns
  about an update only once it is `ready`); `install()` sets the pet's `quitting` flag, saves the
  pet position, then `quitAndInstall()`, falling back to `ready` if the app is still running.
  Errors are **codes** (`offline`, `feed`, `download`, `install`), never raw messages. Check at
  start (after the window shows), every 6 hours with jitter, on `powerMonitor` `resume`, and on
  demand; `unref()` the timer. Download progress is reported, throttled to 4 Hz.
- IPC (`main-preload.cts`, sandboxed CommonJS like the pet's): `window.hushDesktop` =
  `{ version: string, platform: "darwin" | "win32" | "linux", updater: { subscribe(cb: (state:
  UpdateState) => void): () => void, check(): Promise<void>, install(): Promise<void> },
  whatsNew(): Promise<WhatsNew | null>, reportTheme(theme: "light" | "dark"): void }`. The preload
  attaches its listener before invoking subscribe and replays the last state to late subscribers;
  main keeps one subscription per `webContents.id`, replaced on reload; **every handler validates
  the sender like `isPetSender`** (exact main-window `webContents`, main frame, app origin) and
  rejects the pet.

```ts
// apps/web/src/lib/desktop.ts (shared types; the renderer's feature detection)
export type UpdateState =
  | { status: "disabled" | "idle" | "checking" | "up-to-date" | "installing" }
  | { status: "downloading"; percent: number }
  | { status: "ready"; version: string }
  | { status: "error"; code: "offline" | "feed" | "download" | "install" };
export type WhatsNew = { version: string; items: string[] };   // at most 5 plain-text lines
export function desktopBridge(): HushDesktop | null;           // `window.hushDesktop` when present
export function createUpdater(): { state: Accessor<UpdateState | null>; check(): Promise<void>; install(): Promise<void> };
```

- Menu: an application menu with "About Hush bot", "Check for Updates…" (enabled only when the
  updater is on), and the standard Edit/Window items so copy/paste shortcuts work.

### 5.3 Update UI (web, Solid)

A "Restart to update" pill in `WorkspaceBar` (`ready`/`installing` only); a one-time "Update
ready" popover anchored to it with "Restart" and "Later", remembered per version in
`localStorage` (`hush-update-seen`); Settings → Updates (state-driven button: "Check for
updates" / "Checking…" / "Up to date" / "Restart to update" / "Couldn't check"); check and
install on the Offline screen. Copy stays minimal; the version only in a tooltip.

### 5.4 Changelog and "What's new"

- `apps/desktop/CHANGELOG.md`, curated by hand: `## <version>` sections with short bullet lines.
  `scripts/changelog.mjs` parses it to `dist/changelog.json` at build; `release.yml` fails when
  the section for the version being released is missing and uses it as the GitHub release body
  and `releaseInfo.releaseNotes`.
- `whatsNew()` in main: compares `app.getVersion()` with the last version recorded in
  `userData/whats-new.json` (atomic small-file write, like the pet position); first run records
  and returns null; a version change returns the items for versions in between (cap 5), marks
  seen **before** returning; a setting (`releaseNotes: false`) turns it off. The web shows a
  small dialog once after an update.

### 5.5 Packaging and CI

- `electron-builder.yml`: add a universal `zip` target next to the DMG, `artifactName` without
  spaces (`Hush-${version}-${arch}.${ext}`), `publish: { provider: generic, url: <placeholder> }`
  overridden at packaging, `dmg.writeUpdateInfo: false` kept, zip update info on, `electron-updater`
  in `dependencies` and asserted inside `app.asar` by a CI step.
- `desktop-build.yml`: build the zip only for releases (`inputs.version != ''`), extract it and
  verify with `codesign`, `stapler validate` and `spctl`, keep `latest-mac.yml` and the
  `.blockmap`. `release.yml`: upload zip + blockmap + yml to the draft (yml last), compose the
  release body from the changelog, then publish. The DMG stays the human download.
- `apps/api/src/desktop-updates.ts`: `createDesktopUpdatesApp({ upstream })` returns a
  Hono app mounted at `/desktop/updates`: `GET /latest-mac.yml` and `GET /<asset>` where the
  asset name matches `^Hush-\d+\.\d+\.\d+-universal\.zip(\.blockmap)?$`; it streams the file from
  `upstream` (`HUSH_DESKTOP_UPDATES_UPSTREAM`, e.g. the releases repository's
  `releases/latest/download/` base, or an object store), sets `Cache-Control` (`no-cache` for the
  yml, `public, max-age=31536000, immutable` for versioned assets), never reads or sets cookies,
  bypasses the request guard and session, and logs nothing. 404 when no upstream is configured.
  Mounted in `app.ts`; `HUSH_DESKTOP_UPDATES_UPSTREAM` (an https directory URL, see
  `.env.example`) is resolved in `hosting.ts`; the pilot manifest points it at the public release
  store's `releases/latest/download/`.
- `apps/api/src/desktop-download.ts` (same upstream): the landing page's link. `GET
  /desktop/download/mac` reads the channel file (cached 60 s), then streams the newest release's
  `Hush-<version>-universal.dmg` under that file name, so the address printed on the site never
  changes and every release is downloadable the moment its channel file is published; `GET
  /desktop/download/latest.json` → `{version, releaseDate, mac}` with `Access-Control-Allow-Origin:
  *` for the page to show the version. The site links to `https://<app host>/desktop/download/mac`.
  Before the first release the link answers a plain "No release yet." page (503), never an error
  object. The landing page bakes the link and the version in at build time (`HUSH_APP_ORIGIN`,
  `HUSH_PUBLISHED_VERSION` build args from `infra/gcp/scripts/build-push.sh`, which reads the
  release store's channel file; the published version is part of the site image tag), and
  `release.yml` redeploys the page from `dev` once a release is public, so the page never fetches
  anything at runtime and still shows "Coming soon" until something is out.

## 6. Verification

- Per package: `pnpm --filter <pkg> check` and `test`. Web typecheck is expected to fail until
  batch H lands; each batch runs its own test files.
- End to end (coordinator): `pnpm check && pnpm test` green; browser run with the scripted
  runtime: streamed text appears live, blocks in order, a sub task created by `delegate` shows
  up in the sidebar and streams while the parent waits, stop cascades, reconnect resumes;
  Electron with `HUSH_DESKTOP_BUNDLED=1` against the local servers: sign in, chat, stream,
  theme, offline screen, update pill with a local fake feed; unsigned local package build to
  check `latest-mac.yml` and the zip name.
- A performance probe (Playwright or a vitest DOM benchmark) streaming 160 deltas into a bot with
  a 300-message history, reporting frame gaps and DOM node identity preservation, compared with
  the React baseline screenshots in the coordinator's scratchpad.
