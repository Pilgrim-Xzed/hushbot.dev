# OpenCode desktop study: what makes it fast, and how hush adopts it (2026-10-08)

A synthesis of eleven read-only sub-studies of the OpenCode desktop app and of hush's current web,
streaming and desktop code. The aim is a single reference for three pieces of work:

1. rewriting hush's web/desktop UI (`apps/web`, React 19) in SolidJS **without changing its design**;
2. moving hush's chat streaming and bot runtime onto the model OpenCode has proven (parts, live-only
   deltas, one multiplexed stream, child sessions);
3. adding an app-update notification, update installation and a "What's new" experience.

**Sources and conventions**

- OpenCode: the public MIT repository `anomalyco/opencode`, branch `dev`, commit `388406238`
  (desktop package version `1.18.35`). OpenCode paths are written relative to that repo root, for
  example `packages/app/src/context/server-sdk.tsx:218-251`.
- hush: paths are prefixed `hush:` because both repos have a `packages/` folder, for example
  `hush:packages/core/src/events.ts:53-103`. Line numbers refer to hush `dev` at `5ea7ccc`.
- electron-updater internals are cited as `electron-updater@6.8.9 out/<file>:<line>`.
- "v1" and "v2" refer to OpenCode's two server protocol generations (section 4.1). The shipped desktop
  app runs on v1 today; v2 is the direction of travel.
- Code excerpts are deliberately tiny. Every claim was read in source by a sub-study; inferences are
  labelled.

---

## Contents

0. [Hush today vs OpenCode at a glance](#0-hush-today-vs-opencode-at-a-glance)
1. [Executive summary: why OpenCode desktop feels fast](#1-executive-summary-why-opencode-desktop-feels-fast)
2. [Desktop shell (Electron) architecture](#2-desktop-shell-electron-architecture)
3. [SolidJS app architecture and idioms](#3-solidjs-app-architecture-and-idioms)
4. [Streaming: server events, transport, client sync, batching, resume](#4-streaming-server-events-transport-client-sync-batching-resume)
5. [Timeline rendering performance](#5-timeline-rendering-performance)
6. [Agents and sub-sessions](#6-agents-and-sub-sessions)
7. [Schedules](#7-schedules)
8. [Updates: state machine, popup UX, install flow, channels](#8-updates-state-machine-popup-ux-install-flow-channels)
9. [Changelog, release notes and "What's new"](#9-changelog-release-notes-and-whats-new)
10. [UI system and polish](#10-ui-system-and-polish)
11. [Testing and performance benchmarking](#11-testing-and-performance-benchmarking)
12. [Recommendations for hush](#12-recommendations-for-hush)
13. [Open questions](#13-open-questions)
- [Appendix A: corrections and disagreements between sub-studies](#appendix-a-corrections-and-disagreements-between-sub-studies)
- [Appendix B: adversarial fact-check log](#appendix-b-adversarial-fact-check-log-2026-10-08)

---

## 0. Hush today vs OpenCode at a glance

| Concern | hush today | OpenCode | Gap |
|---|---|---|---|
| UI framework | React 19, one 2,221-line `Home` holds all signed-in state (`hush:apps/web/src/screens/Home.tsx`) | SolidJS 1.9.10 (patched), fine-grained stores, ~10 layered contexts | Every bot event and every keystroke re-renders `Home` and the sidebar |
| Renderer delivery | Remote: the shell loads the hosted web app (`hush:apps/desktop/src/main.ts:43,92-107`) | Bundled, served from disk over a privileged `oc://renderer` scheme (`packages/desktop/src/main/windows.ts:35-45,291-343`) | First paint depends on the network; offline launch shows a blank window |
| Event stream | One oRPC SSE stream **per selected bot**, torn down on every switch (`hush:apps/web/src/screens/Home.tsx:826-894`) | **One** SSE stream per server for every session, child sessions included (`packages/app/src/context/server-sdk.tsx:260-317`) | Background bots and task sessions are polled every 3-20 s |
| Client ingest | Each event replaces an immutable `ChatState` via `setState` | 16 ms frame-paced queue, adjacent coalescing, one `batch()` per flush | No batching at all |
| Token deltas | Persisted as `progress` rows every 50 ms, then pruned; **disabled in production** (`hush:apps/api/src/app.ts:282-284`); `liveText` is never rendered | Live-only events, never written to the DB; durable writes at part boundaries | Users see no streaming text |
| Message model | One bot message written at run end: `[steps, text, images]` (`hush:packages/core/src/executor.ts:561-617`) | Message plus ordered, id-addressed parts (text, reasoning, tool, ...) created as they stream | Ordering of text and tools is lost; a crash loses the whole reply |
| Resume | Durable per-bot `seq` with gap-free replay (`hush:packages/core/src/events.ts:53-103`) | v1: no cursor, resync on reconnect; v2: per-session `after=seq` stream | **hush is stronger here; keep it** |
| Sub-sessions | User-created child bots (`parentBotId`); no runtime link, no cancel cascade | Model-spawned child sessions via the `task` tool; cascade cancel; same stream | No delegation, no live child status |
| Schedules | Real feature: 30 s ticker, CAS claim, DST-correct (`hush:packages/core/src/schedules.ts`) | No in-app scheduler; scheduled runs exist only through the GitHub Action's `schedule` trigger (GitHub's cron runs a headless OpenCode, section 7) | **hush is ahead** in-product |
| Updates | None: `publish: null`, DMG only (`hush:apps/desktop/electron-builder.yml:20-42`) | electron-updater state machine, titlebar pill, atomic draft-then-publish feed | Everything to build |
| What's new | None; boilerplate release notes (`hush:.github/workflows/release.yml:158-159`) | Version-diffed highlights dialog, LLM-assisted changelog | Everything to build |
| Perf testing | 843 unit/component tests, no perf or stability suite | Production-build benchmarks, per-frame stability oracle, SSE fixtures | No way to measure "as smooth as OpenCode" |

---

## 1. Executive summary: why OpenCode desktop feels fast

OpenCode's smoothness is not one trick. It is a stack of small mechanisms, most of them separately
tested. In order of impact:

1. **First paint never waits on anything.** The renderer is a local bundle served from disk through
   `oc://renderer` (`packages/desktop/src/main/windows.ts:35-45`). Windows are created `show:false`
   with a theme-matched `backgroundColor` and shown on `ready-to-show` (`windows.ts:176-205,229-231`). A
   blocking `oc-theme-preload.js` in `<head>` applies the cached theme before CSS or JS load
   (`packages/app/public/oc-theme-preload.js:1-40`). Solid renders a splash immediately while startup
   resources resolve in parallel (`packages/desktop/src/renderer/index.tsx:326-332,439-452`). No white
   flash, no wrong-theme flash.
2. **The main process stays idle.** The agent server runs in an Electron `utilityProcess` sidecar (v1)
   or a detached background CLI service (v2) (`packages/desktop/src/main/server.ts:57-184`,
   `background-cli.ts:19-58`). The renderer streams straight from that server over HTTP + SSE; **no chat
   or agent data ever crosses IPC** (section 2.6).
3. **One multiplexed event stream per server.** Every session of every project, child sessions
   included, arrives on one SSE connection, tagged with its own `sessionID`/`messageID`/`partID`
   (`packages/app/src/context/server-sdk.tsx:260-317`). Switching sessions costs no network.
4. **Frame-paced ingest.** Events go into a double-buffered queue, adjacent duplicates are coalesced
   (snapshots replace, text deltas concatenate), and the queue is flushed at most every 16 ms inside a
   single Solid `batch()` (`server-sdk.tsx:59-160,218-251`). The read loop yields a macrotask every 8 ms
   (`:289-291`). Hundreds of tokens per second become at most ~60 store transactions per second.
5. **A normalized, id-keyed store with surgical writes.** `message[sessionID]` and `part[messageID]`
   are id-sorted arrays; writes binary-search and `reconcile` one item or `produce`-append one string
   field (`packages/app/src/context/server-session.ts:1053-1060,1142-1149,1221-1230`). Streaming a token
   updates one text node, never the list.
6. **Tokens never touch the database.** On the server, text/reasoning deltas are live-only events; the
   database is written only at part boundaries with the **full** part (`packages/opencode/src/session/processor.ts:500-546`).
   Durable events commit in one SQLite `BEGIN IMMEDIATE` transaction with their projections, then
   broadcast (`packages/core/src/event.ts:205-367`). A dropped delta self-heals at the next boundary.
7. **Snapshot-versus-live reconciliation.** When a page of messages is fetched mid-stream, every live
   event that touched the session during the fetch wins over the fetched copy; tombstones stop stale
   pages resurrecting removed content; a prefix rule keeps unpersisted delta text from "rewinding"
   (`server-session.ts:87-184,632-645`). About 75 unit tests pin these races.
8. **Client-minted ascending IDs.** The composer mints the user message and part ids
   (`packages/app/src/utils/id.ts:16-59`); the server stores the same ids, so its echo is an upsert over
   the optimistic row (`server-session.ts:1322-1378`). The user's bubble appears in the same frame as
   the click.
9. **Explicit remount boundaries.** Subtrees are keyed only on identities whose change must destroy
   state (server, workspace, draft); session switches are deliberately reactive
   (`packages/app/src/app.tsx:119-127`, `packages/app/src/pages/session.tsx:155-158,282-293`). Per-key
   state lives in `createRoot` registries with LRU, TTL and pins rather than in components
   (`packages/app/src/context/global.tsx:43-71`).
10. **A projection that keeps its identity.** The timeline is a pure projection of messages into typed
    rows; a reconciler returns the **previous array** when nothing structural changed, so the virtualizer
    and row components do no work while text streams (`packages/app/src/pages/session/timeline/row-reconciliation.ts:6-29`).
11. **Hardened virtualization and stick-to-bottom.** TanStack `solid-virtual` with end anchoring, a
    per-session measurement cache, staged overscan, pinning of the streaming row, a patched offset clamp,
    and a 250 ms user-gesture gate so virtualizer corrections are never mistaken for the user scrolling
    (`packages/app/src/pages/session/timeline/message-timeline.tsx:411-552`, `packages/ui/src/hooks/create-auto-scroll.tsx`).
12. **Incremental, off-thread markdown.** Text splits into frozen blocks plus one live tail; parsing and
    highlighting run in a worker with latest-wins queues; the DOM is patched per block with `morphdom`
    and code tokens are appended, never re-rendered (`packages/session-ui/src/components/markdown-stream.ts`,
    `markdown.tsx`). Large bursts are revealed in 24 ms paced steps snapped to word boundaries
    (`packages/session-ui/src/components/message-part.tsx:252-347`).
13. **Work off the critical path.** The event stream, directory bootstrap, stale refreshes and heavy
    tool bodies start after the first frame via `requestAnimationFrame` + `setTimeout(0)`
    (`packages/app/src/context/server-sync.tsx:633-648`); providers render with defaults rather than
    blocking on storage (`gate: false`, `packages/ui/src/context/helper.tsx:3-38`).
14. **CSS-first, zero-layout polish.** Components style through `data-component`/`data-slot`
    attributes in cascade layers; activity indicators stack states in one grid cell so they never change
    size; chrome motion is 80-150 ms with faster exits (section 10).
15. **Performance is measured, not hoped for.** Production-build Playwright benchmarks stream 160 deltas
    into a 320-turn session under 30x CPU throttle and record frame gaps, long tasks, layout shift and
    remounts; a stability oracle samples DOM geometry every frame (`packages/app/e2e/performance/**`).

> **The sub-session answer in one paragraph.** A child session is just another session row with a
> `parentID`. It runs its own loop under its own per-session runner, publishes its own events tagged with
> its own `sessionID`, and has its own per-session sequence. On the client, every write is an
> idempotent, id-addressed upsert into a slot keyed by session, message and part id, coalescing merges
> only *adjacent* events with the *same* part key, and there is no shared "live text" buffer or global
> "isStreaming" flag. A child's events therefore cannot physically reach the parent's arrays, so
> interleaving on one stream is harmless. Full details in section 6.5.

**What OpenCode does not rely on.** No V8 snapshot or code cache, no `backgroundThrottling:false`, no
CSP tuning, and (since commit `e59ba24b8`) no client-side heartbeat watchdog. The speed comes from local
loading, process isolation, fine-grained rendering, frame batching and buffered persistence.

**Weaknesses not to copy** (detailed in their sections): no client idle watchdog, a fixed 250 ms
reconnect with no backoff, a volatile stream with ~1,400 lines of reconciliation to compensate,
`Access-Control-Allow-Origin: *` rewriting on every response, no CSP, Sentry, URL logging, and
unvalidated updater IPC.

---

## 2. Desktop shell (Electron) architecture

### 2.1 Process layout

```
Electron main (ESM, one Effect program)       utilityProcess "opencode server" (v1)
  windows, menus, IPC, updater, stores  ──fork──▶  Server.listen(127.0.0.1:<random>, basic auth)
        │ contextBridge (sandboxed CJS preload)            ▲
        ▼                                                  │ HTTP + SSE (cors: oc://renderer)
BrowserWindow renderer: oc://renderer/index.html ──────────┘
  PlatformProvider(desktop adapter) → AppBaseProviders → AppInterface
```

- **Main** (`packages/desktop/src/main/index.ts:115-424`) owns lifecycle, windows, dialogs, menus,
  persistence and the sidecar's lifetime. It does no agent work, so menus and window drags stay
  responsive under load.
- **Sidecar.** Main binds `127.0.0.1:0`, generates a per-launch `randomUUID()` password, and sends it
  over a MessagePort (never argv, never logged) (`index.ts:350-391`, `server.ts:132-138`). The child
  lazily `import()`s the prebuilt server bundle, so it never loads in main (`sidecar.ts:57`). Health is
  polled every 100 ms with a 3 s per-request timeout, raced against child exit so a crash fails fast
  (`server.ts:144-163,186-211`). Stop waits 6 s then kills (`server.ts:165-181`).
- **v2 background service** (`OPENCODE_SIDECAR_V2=1`): a CLI daemon staged to `userData/cli/<version>/`
  with an atomic rename, so the long-lived process never runs out of the `.app` bundle an update will
  replace (`background-cli.ts:60-78`). It outlives the window.
- **Isolation pays off:** a server crash takes down only the utility process; the renderer's
  `ConnectionGate` shows a retrying "server unreachable" state (`packages/app/src/app.tsx:430-499`).

### 2.2 Startup sequence and first paint

| Step | Where | Why it matters |
|---|---|---|
| Per-channel identity: `appId`, `userData` (`ai.opencode.desktop[.dev/.beta]`) | `index.ts:125-147` | Dev, beta and prod install side by side without sharing data |
| Logging and local-only crash reporter first | `index.ts:149-150`, `logging.ts:22-42` | Everything afterwards is diagnosable |
| `open-url` registered before `whenReady` | `index.ts:218-222` | macOS can deliver the launching deep link early |
| Privileged `oc` scheme (`secure, standard, supportFetchAPI, stream`) | `windows.ts:35-45` | Real origin semantics: storage, CORS, Notifications, `crypto.subtle` |
| Updater `start()` + 10-minute `unref()`'d re-check | `index.ts:315-318` | Never blocks first paint, never keeps the process alive |
| Windows created after the sidecar is healthy | `index.ts:409` | No "connecting" blink, at the cost of up to 30 s on a failing health check (a known rough edge) |
| Renderer: splash, then four startup resources in parallel | `renderer/index.tsx:349-352,379-381` | One `ready` memo gates the app |
| Theme push-back: renderer sends its computed `--background-base` to main | `renderer/index.tsx:364-371`, `windows.ts:76-82` | Reloads and new windows open in the right colour |

The renderer uses Solid Router's `MemoryRouter`; the page URL never changes, and the last in-app route is
persisted per window, accepting only values that start with `/` and not `//`
(`renderer/index.tsx:85-111`). Reloads, relaunches and update restarts land on the same screen.

### 2.3 The `Platform` adapter

`Platform` (`packages/app/src/context/platform.tsx:31-143`) is the only seam between the shared app and
its host: a discriminated union on `platform: "web" | "desktop"` with optional capabilities (`storage`,
`draftStore`, `updater`, `notify`, `fetch`, pickers, zoom, `runDesktopMenuAction`, ...). The web entry
supplies a minimal object (`packages/app/src/entry.tsx:119-131`); the desktop entry builds one from
`window.api` (`packages/desktop/src/renderer/index.tsx:113-318`). The app never imports Electron; every
desktop surface hides behind `<Show when={platform.updater}>`-style checks.

### 2.4 IPC design

- `invoke`/`handle` for requests, `send`/`on` for fire-and-forget, and main-to-renderer pushes for
  `menu-command`, `deep-link`, `updater-state`, zoom and fullscreen (`packages/desktop/src/main/ipc.ts:65-308`).
- **Subscriptions** are a `Map<webContents.id, unsubscribe>`; subscribing again replaces the previous
  subscription, which handles renderer reloads (`updater-subscriptions.ts:1-20`). The preload keeps one
  IPC listener per page, fans out to many callbacks and replays the last state to late subscribers
  (`preload/index.ts:5-11,39-58`).
- Window-scoped calls resolve the window from `event.sender`; they never accept a window id from the
  renderer (`ipc.ts:246-293`).
- One typed contract, `ElectronAPI` (`preload/types.ts:45-116`). **Gap:** channel names are bare strings
  in three places and a preload method (`installCli`) has no handler. Most handlers trust any frame;
  only `set-native-translations` validates the sender's main frame (`ipc.ts:105-113`).
- Picked files use one-shot capability tokens with a 20 MB budget (`attachment-picker.ts:7-57`), a good
  pattern for any future hush file bridge.

### 2.5 Windows, menus, deep links, persistence

- **Window state:** per-window bounds (`electron-window-state`), a window registry that keeps ids when
  the last window closes or the app quits and forgets ids on deliberate closes (`window-registry.ts:3-47`).
  The updater sets the quitting flag before `quitAndInstall` because Electron closes windows before
  `before-quit` (`updater.ts:35-47`).
- **Menus from one model:** `DESKTOP_MENU` (`packages/app/src/desktop-menu.ts:74-298`) drives the native
  macOS menu and the renderer-drawn Windows menu. Each entry has exactly one behaviour: a command id run
  by the renderer's command registry, a main-process action, a native role, or an external link.
- **Deep links:** allowlisted hosts and parameters (`packages/app/src/pages/layout/deep-links.ts:1-50`),
  a pending queue drained on boot. Rough edge: a link delivered live also stays queued and can replay.
- **Draft store (the composer-lag fix, commit `6ff0adef2`):** electron-store rewrote a whole JSON file
  synchronously on every keystroke, blocking main and queuing IPC replies. Drafts now go to SQLite (WAL)
  behind a 500 ms single-transaction write buffer, with content-addressed (SHA-256) blobs for pasted
  images (`packages/desktop/src/main/draft-store.ts:16-82`).
- **Store GC** at startup deletes empty stores, drafts older than 30 days and all but the newest 100
  (`store-cleanup.ts:17-62`).

### 2.6 Why streaming never touches IPC

The sidecar is started with `cors: ["oc://renderer"]` (`sidecar.ts:64`), and the renderer fetches the
event stream with the webview's own `fetch` for loopback servers (`packages/app/src/context/server-sdk.tsx:191-200`).
IPC carries only native jobs (pickers, store, updater, window state, menus). Serialisation and main-thread
hops are never on the token path.

### 2.7 Diagnostics and recovery

- electron-log writes one directory per launch, capped at 5 MB per file and 7 days
  (`logging.ts:22-34,118-131`); `crashReporter` with `uploadToServer:false` (`logging.ts:36-42`).
- Hang diagnosis: on `unresponsive`, main samples `collectJavaScriptCallStack()` every second for 15 s
  and logs a stack histogram (`unresponsive.ts:8-70`).
- Recovery dialogs for `did-fail-load`, `render-process-gone` and `unresponsive` (Relaunch / Export Logs
  / Quit or Keep Waiting) behind a "showing" guard (`windows.ts:345-472`).
- The fatal error page still offers "Check for updates" / "Install update", so a broken build can update
  itself out of trouble (`packages/app/src/pages/error.tsx:247-266,324-336`).

### 2.8 Security posture

| Control | OpenCode | For hush |
|---|---|---|
| `contextIsolation`, `sandbox`, no Node | Yes (`windows.ts:199-204`) | hush already does this |
| Navigation lock | `will-navigate` per window only | **hush is stronger:** `web-contents-created` covers redirects and webviews (`hush:apps/desktop/src/main.ts:74-85,313`) |
| Permission handlers | Default-deny, allow notifications and clipboard write for the trusted URL only (`windows.ts:481-496`) | **Copy**; hush has none |
| CORS | Adds `Access-Control-Allow-Origin: *` to every response (`windows.ts:211-221,502-506`) | **Never copy**; hush authenticates with cookies |
| CSP | None | Add a strict CSP before any main-window bridge |
| IPC sender validation | Mostly absent | hush's `isPetSender` (`hush:apps/desktop/src/main.ts:232-242`) is the template |
| Logging | Full deep-link URLs, renderer console mirrored, net log | Breaks hush invariant 3; do not copy |
| Sentry | Renderer, when a DSN is baked in | Breaks invariant 4; do not copy |

### 2.9 Hush's shell today

| Concern | hush (`hush:apps/desktop`) |
|---|---|
| Renderer | Remote URL baked as `hushWebUrl` at packaging (`main.ts:35-43`, `url-policy.ts:40-54`) |
| Main window | 1280x800, hardened, **no preload** (`window-options.ts:4-5,37-50`), shown immediately on a `--paper` background (`window-theme.ts:7-18`) |
| Pet window | Transparent, always on top, with a narrow validated `hushPet` bridge (`pet-preload.cts:11-17`, `main.ts:232-288`) |
| Load failure | `loadURL(...).catch(() => {})` swallows errors; no `did-fail-load` handler, so an offline launch is a blank window (`main.ts:106`) |
| Menu, deep links, updater, window persistence | None |
| Single instance | Yes; dev and release builds share `appId io.oaksignal.hush` and the profile (`electron-builder.yml:7`, `main.ts:47-51`) |

### 2.10 The renderer-delivery decision

Bundling the Solid renderer the OpenCode way would make first paint local, but hush's API relies on
same-origin `__Host-` cookies with `SameSite=Lax` (`hush:apps/api/src/cookies.ts:13-15,32-36`), an
Origin/`Sec-Fetch-Site` guard (`hush:apps/api/src/request-guard.ts:35-50`), relative `/rpc` URLs and
`CORP: same-origin` on images (`hush:apps/api/src/app.ts:405`). A custom `hush://` origin breaks all of
these unless the protocol proxies every API path.

| Option | First paint | UI update cadence | Auth model | Verdict |
|---|---|---|---|---|
| Keep remote (today) + `show:false`/theme preload/splash + local offline page | One RTT for `index.html` | Every web deploy | Unchanged | **Do this for the rewrite** |
| Intercept `https://<app host>` static paths in the main window's session and serve them from the bundle; pass everything else through with `net.fetch(..., { bypassCustomProtocolHandlers: true })` | Local | Only with desktop releases | Unchanged origin and cookies | Prototype later; must prove SSE and frame-stream pass-through |
| Custom `hush://app` scheme | Local | Only with desktop releases | Needs a full API proxy or a weaker guard | Avoid |

---

## 3. SolidJS app architecture and idioms

### 3.1 Package topology

| Package | Role |
|---|---|
| `packages/app` | Product UI: routes, contexts, pages; shared by web and Electron |
| `packages/ui` | Design system: Kobalte wrappers, per-component CSS, themes, dialog/toast contexts, hooks (`createAutoScroll`) |
| `packages/session-ui` | Presentational session rendering (parts, tool cards, streaming markdown). Data is injected through a `DataProvider` (`packages/session-ui/src/context/data.tsx:49-71`), so it has no SDK coupling |
| `packages/desktop` | Electron shell; the renderer builds a `Platform` and mounts `AppInterface` |

Dependency direction is strictly app → session-ui → ui. Packages ship raw TSX via `exports` maps
(`"./*": "./src/components/*.tsx"`), so there is no prebuilt `dist` to go stale.

Pinned versions: `solid-js 1.9.10` (patched), `@solidjs/router 0.15.4`, `@kobalte/core 0.13.11`,
`@tanstack/solid-query 5.91.4`, `@tanstack/solid-virtual 3.13.32` (virtual-core `3.17.3` patched),
`vite 7.1.4`, `vite-plugin-solid 2.11.10`, `tailwindcss 4.1.11`.

### 3.2 Provider composition and remount boundaries

```
AppBaseProviders (packages/app/src/app.tsx:393-428)
  Meta → Font → Theme → Language → UiI18nBridge → ErrorBoundary → Query → Dialog → File
AppInterface (app.tsx:557-613)
  ServerProvider(gate) → GlobalProvider(createRoot per server) → Settings → ConnectionGate
    → Router(root = Tabs → Permission → Notification → Command/Highlights → Layout) → Routes
```

Theme and language sit outermost so the error page and splash are always themed and translated; the
`ErrorBoundary` sits inside them but outside data, so any data-provider crash still renders a styled page.

| Boundary | Keyed on | Where |
|---|---|---|
| Selected server shell | `server.key` | `app.tsx:548-555` |
| Server identity for a session URL | `params.serverKey` | `app.tsx:110-128` ("Session changes must NOT remount this subtree") |
| Workspace on the session page | `scope\0directory` | `pages/session.tsx:282-293` (remounting would destroy terminals and prompt state) |
| Session | **nothing; reactive** | `pages/session.tsx:155-158` |

The rule: **key a subtree only on the identity whose change must destroy state; make every finer change
reactive.** A tab switch costs a few memo re-evaluations, not a teardown.

`createSimpleContext({ name, init, gate })` (`packages/ui/src/context/helper.tsx:3-38`) builds every
context. Almost all set `gate: false` (render defaults now, reconcile when storage arrives); only the
server list gates. Contexts whose value can change return **memos**, not values
(`server-sdk.tsx:386-401`), the Solid equivalent of a context value changing without remounting
consumers.

### 3.3 Long-lived state in `createRoot` registries

Solid disposes computations with their owner. OpenCode uses that to give state a lifetime independent of
the component that first asked for it.

| Registry | Lifetime | Mechanism |
|---|---|---|
| Server contexts (SDK, stream, sync) | While the server is in the list | `createRoot(fn, owner)` in `context/global.tsx:43-71` |
| Directory stores | LRU 30 + 20 min idle TTL unless pinned | `context/global-sync/child-store.ts:152-298`, `eviction.ts:3-28` |
| Per-tab memory | Until the tab closes | `context/tab-memory.ts:8-36` |
| Session content | LRU 40, never evicting protected sessions | `global-sync/session-cache.ts:5`, `server-session.ts:513-535` |
| Timeline measurements | LRU 16 sessions | `message-timeline.tsx:541-551` |

Patterns worth copying: capture `getOwner()` once and create later under it; pin a resource for the
lifetime of the reading component (`pinForOwner`, `child-store.ts:83-101`); guard every async
continuation with a generation token (`server-session.ts:234-245`, `pages/session/session-ownership.ts:3-37`).
Caveat: `createRefCountMap` creates items under the first consumer's owner (`utils/refcount.ts:22-30`);
a port should create refcounted items under their own `createRoot`.

### 3.4 Two kinds of data, two tools

- **Request/response data** (config, providers, lists) uses TanStack Solid Query with scope-prefixed keys
  and refetch-on-focus/mount/reconnect **off**; freshness comes from server events that invalidate
  queries (`app.tsx:281-292`, `server-sync.tsx:93-201,597-598`).
- **Live, event-sourced data** (sessions, messages, parts, statuses, permissions) lives in stores mutated
  by reducers (section 4.5). Query state is exposed through getters on the store object, so consumers
  never know which is which (`server-sync.tsx:266-289`).

### 3.5 State idioms observed

- **`createStore` over many signals** (`packages/app/AGENTS.md`), with path setters
  (`setUi("scroll", "bottom", true)`), filter paths (`notification.tsx:439`), `produce` for splices and
  `reconcile(next, { key: "id" })` to replace arrays while keeping unchanged items' identity.
- **`batch`** in async callbacks and timers (Solid already batches inside handlers and effects).
- **`createMemo` with `equals`** (`utils/same.ts`) and the previous-value form for structural sharing
  (`projection.ts:44-46`); a "latch" memo that flips once (`session.tsx:1346-1349`).
- **`on(deps, fn, { defer: true })`** for explicit dependencies (~96 uses); `untrack` for reads that must
  not subscribe.
- **`createComputed`** for transition detectors that must run before render (`session.tsx:621-631`);
  `createRenderEffect` for synchronous DOM toggles (`app.tsx:294-309`).
- **`startTransition`** to commit tab state and navigation atomically (`tabs.tsx:162-191`).
- **Hard-won lesson:** a `createResource` created inside a router navigation that suspends "deadlocks
  the URL commit and double-mounts the session header portals"; session resolution is imperative and
  failures are rethrown from a memo into a scoped error boundary (`pages/session/session-lineage.ts:12-68`).
- **Persistence:** `persisted()` (`utils/persist.ts:568-704`) adds typed scopes, versioned keys with a
  legacy migration chain, deep merge onto defaults, an LRU read cache, quota eviction, and a
  `ready()` + `ready.promise` API.

### 3.6 React → Solid cheat-sheet (with hush's real occurrences)

Core mental model: **components run once.** JSX expressions and computations re-run; component bodies do
not. Reactivity is tracked by *reading* signals or store properties inside a tracking scope.

| React | Solid | hush sites that need it |
|---|---|---|
| `useState` (one value) | `createSignal` | ~302 `useState` lines |
| `useState` for an object / many fields | `createStore` + path setters | `Home.tsx` (46 states), `SpacesView.tsx` (23) |
| `useReducer` with spread copies | `createStore` + `produce`/`reconcile` | `Pet.tsx:104`; the chat reducer (section 4.11) |
| `useMemo` | `createMemo` (+ `equals`) | every value derived in a component body (`Home.tsx` §7.5a of the inventory, `Dashboard.tsx:98-122`) |
| `useEffect(fn, [deps])` | `createEffect(on([deps], fn, { defer }))` | 25 `biome-ignore useExhaustiveDependencies` sites must become explicit `on(...)`; especially the chat session effect (`Home.tsx:828-894`), which reads `bots` but must re-run only on `[selectedId, chatAttempt]` |
| `useEffect(fn, [])` | `onMount` + `onCleanup` | polling loops (`Home.tsx:693-758,760-778`) |
| `useLayoutEffect` | `createRenderEffect` | 7 sites (`ChatThread.tsx:50,57`, `MessageComposer.tsx:145,151`, ...) |
| `useRef` for a value / stale-closure mirror | a plain `let`, or delete it (getters are always current) | ref mirrors in `App.tsx:83-90`, `Home.tsx:192-198`, `SpacesView.tsx:198-246`, ... |
| Ref read during render | make it a signal | `QuickSetup.tsx:225,250,258,390`, `Home.tsx:1654`, `AgentCardsPanel.tsx:357-462` |
| `memo` with comparator | delete; per-field memos | `ChatThread.tsx:31,169,196,427,483` |
| `useSyncExternalStore` | `from(...)` or signal + `onCleanup(subscribe(...))` | `ThemeToggle.tsx:5`, `SettingsView.tsx:49-51` |
| `useId` | `createUniqueId` | 45 sites |
| `createPortal` | `<Portal mount={document.body}>` (adds a wrapper `div`) | `ChatImage.tsx:131`, `BotChatItem.tsx:214` |
| `key=` to remount or restart an animation | `<Show when={k()} keyed>` or a `Keyed` helper | ~22 semantic uses (`App.tsx:291,334,365`, `ChatThread.tsx:117,487`, `PetMascot.tsx:304,312`, ...) |
| `array.map` in JSX | `<For>` (keyed by reference) or `<Index>` (by position) | ~90 JSX sites |
| `cond && <X/>`, early `return` | `<Show>`, `<Switch>`/`<Match>` | `Home.tsx:1446`, `AgentPanel.tsx:326,395`, all of `App.tsx` render |
| Prop destructuring, default params | `props.x`, `splitProps`, `mergeProps` | all ~75 component signatures; ~60 defaults |
| `onChange` on text inputs | `onInput` (DOM `change` fires only on commit) | ~22 sites; tests switch `fireEvent.change` → `fireEvent.input` |
| Transforming controlled input | write back `e.currentTarget.value = next` | `Login.tsx:85-88` (formatter), `ComposerVoiceDialog.tsx:311-312` |
| `onX={cond ? fn : undefined}` | always bind, check inside (handlers are not reactive props) | `ComputerPanel.tsx:756-801`, `WorkspaceBar.tsx:49-62` |
| Render helper functions returning JSX | real components that read signals at the leaves | **`SpacesView.tsx:798-1321`**: a naive port recreates the editor DOM per keystroke and drops focus |
| `style={{ left: 12 }}` | `style={{ left: "12px" }}` (no auto `px`), kebab-case keys | `BotChatItem.tsx:372` (a real bug if ported naively) |
| SVG `strokeWidth` etc. | kebab-case attributes | `ChatWallpaper.tsx:120-122`, `BotChatItem.tsx:432-433`, `AuthEntrance.tsx:68` |
| `onDoubleClick`, `onKeyDownCapture`, `event.nativeEvent` | `onDblClick`, `oncapture:keydown`, `event` | `ComputerPanel.tsx:894`, `BotChatItem.tsx:134`, `MessageComposer.tsx:228-229` |
| `inert={bool}` | `inert={x \|\| undefined}` or `bool:inert` | `App.tsx:362`, `Home.tsx:1760,2019` |
| Name collision | rename | `ScheduleView.tsx:764` declares `Switch` |
| `ErrorBoundary` class | `<ErrorBoundary fallback={(e, reset) => ...}>`; throw from a memo to reach it | new |
| Context resolution | by **owner**, not DOM: dialogs and toasts rendered at the root must be mounted under the caller's owner | section 10.2 |

Two Solid-specific traps OpenCode guards with tests: evaluating JSX or reading accessors outside an owner
(in a handler after `await`, in a timer, in a module registry) creates computations that are never
disposed (`packages/app/test-browser/toast-owner.test.ts:44-63`); and under Node conditions Solid resolves
its server build, where effects do not run, so tests must use the `browser` condition
(`packages/app/package.json:24`).

---

## 4. Streaming: server events, transport, client sync, batching, resume

### 4.1 Two server generations in one process

`packages/opencode/src/server/routes/instance/httpapi/server.ts` mounts both. The shipped desktop probes
`/global/health`, picks v1, subscribes to `/global/event` and posts to `/session/:id/prompt_async`
(`packages/app/src/utils/server-protocol.ts:24-35`, `server-compat.ts:200-235`). The v2 "Session Drain"
runtime lives under `/api/*` and fixes several v1 races. Both publish through one bus, `EventV2`.

### 4.2 The event bus: persist, project, then broadcast

`Event.define({ type, durable?: { version, aggregate }, schema })` (`packages/schema/src/event.ts:42-70`):

- **Durable** events name an aggregate (always `sessionID` for session events). `commitDurableEvent`
  (`packages/core/src/event.ts:205-367`) runs inside `Effect.uninterruptible` and a SQLite
  `BEGIN IMMEDIATE` transaction: read the aggregate's seq, assign `seq = latest + 1`, **run every
  projector for the type in the same transaction**, insert the event row, commit. Replays with an
  existing seq must match exactly (idempotent replay) or the process dies with "Replay diverged".
- **Live** events have no `durable` key and are fanned out but never stored.
- After commit, listeners run synchronously in publish order, each wrapped so a broken listener cannot
  make a committed write look failed (`event.ts:398-417`).

Consequences: a client never sees an event that is not yet persisted; per session, seq is gapless and
total; across sessions there is no shared counter to contend on. SQLite runs WAL with
`synchronous=NORMAL` (`packages/core/src/database/database.ts:27-32`), so small boundary transactions are
sub-millisecond, which is what makes "persist every part boundary" affordable.

The v2 projector delegates to a pure reducer, `SessionMessageUpdater.update(adapter, event)`, with SQLite
and in-memory adapters (`packages/core/src/session/message-updater.ts:19-395`): **the same reducer can
build state on the server and on a client.**

### 4.3 What is written, and when (v1)

| Provider event | Action | DB write? | Wire event |
|---|---|---|---|
| `text-start` / `reasoning-start` | Create the part with empty text | yes | `message.part.updated` (full part) |
| `text-delta` / `reasoning-delta` | Append in memory only | **no** | `message.part.delta {sessionID, messageID, partID, field, delta}` |
| `text-end` / `reasoning-end` | Write the full text, `time.end` | yes | `message.part.updated` |
| `tool-input-start` | Tool part `pending` | yes | `message.part.updated` |
| `tool-call` | `running` with parsed input | yes | `message.part.updated` |
| Tool progress | Full read-modify-write of the part, **every callback** | yes | `message.part.updated` |
| `tool-result` / `tool-error` | `completed` / `error` | yes | `message.part.updated` |
| `step-finish` | Usage, cost, step-finish part, assistant message | yes | `message.updated` |

Source: `packages/opencode/src/session/processor.ts:278-551`. Two lessons: the per-callback tool-progress
write (bash output up to 30 KB per chunk, `packages/opencode/src/tool/shell.ts:486-528`) is a known v1
cost, and the v2 schema itself says tools should "checkpoint ... at a bounded cadence"
(`packages/schema/src/session-event.ts:327-330`). v2 buffers deltas in a `fragments` map and writes one
durable `*.ended{text}` per block, and its publisher dies on protocol violations (delta before start,
duplicate result) instead of corrupting history (`packages/core/src/session/runner/publish-llm-event.ts:54-423`).

`cleanup()` runs in `Effect.ensuring` after every step: it flushes partial text, waits up to 250 ms for
in-flight tools, marks the rest `error` with `metadata.interrupted`, and stamps completion
(`processor.ts:553-611`). **Partial output survives aborts and errors.**

### 4.4 The turn engine

- **Decoupled from HTTP.** `prompt_async` forks the work and returns 204 immediately
  (`.../handlers/session.ts:311-329`); closing the client does not stop a run.
- **One runner per session.** A `SynchronizedRef` state machine `Idle | Running | Shell | ShellThenRun`
  (`packages/opencode/src/effect/runner.ts:33-215`). A prompt sent while busy **joins** the running loop,
  which re-reads history each iteration and picks the new user message up (steering). Different sessions
  run concurrently on separate fibers.
- **v2 closes a lost-wakeup race** with a per-key `RunCoordinator`: a wake during a drain sets
  `pendingWake`, and a successor drain starts when the current one settles
  (`packages/core/src/session/run-coordinator.ts:24-104`). v2 also distinguishes `steer` (promoted at the
  next provider-turn boundary) from `queue` (promoted when the drain would go idle)
  (`packages/core/src/session/input.ts:245-288`), and admission is idempotent by message id.
- **Cancellation is fiber interruption.** `POST /session/:id/abort` → `Runner.cancel` → `Fiber.interrupt`,
  which waits for finalizers (`runner.ts:171-202`). The LLM stream holds an `AbortController` as a scoped
  resource, so interruption aborts the provider request and every tool signal
  (`packages/opencode/src/session/llm.ts:357-381`). The abort call returns only after state is settled
  durably.
- **Retries own the policy.** SDK retries are disabled (`maxRetries: 0`); OpenCode classifies retryable
  errors, honours `retry-after-ms`/`retry-after`, backs off `2000 ms x 2^(n-1)` plus 25% jitter (30 s cap,
  at most 5 attempts) and publishes `session.status = {type:"retry", attempt, message, next}` with an
  **absolute** `next` before sleeping (`packages/opencode/src/session/retry.ts:26-207`). The UI counts
  down locally without polling.
- **Status is a separate live channel:** an in-memory per-directory map where `idle` deletes the entry,
  so `GET /session/status` returns exactly the busy and retrying sessions for reconnect hydration
  (`packages/opencode/src/session/status.ts:21-52`).

### 4.5 Transport

| Layer | Mechanism | Where |
|---|---|---|
| Client read | `fetch()` + `ReadableStream` reader, **not** `EventSource` | `packages/sdk/js/src/v2/gen/core/serverSentEvents.gen.ts:78-239` (v1), `packages/client/src/generated/client.ts:192-249` (v2) |
| Parsing | `TextDecoder.decode(chunk, {stream:true})` for split UTF-8, trailing `\r` carried across chunks, split on blank line, synthetic flush at end | same |
| Overflow guard | Throws if an unterminated block exceeds 1 MiB | `client.ts:215` |
| Server subscribe order | The v1 per-directory `/event` and the v2 `/api/event` routes register the listener **before** `server.connected` is emitted, so nothing published during stream start is lost. **Exception (fact-check):** the v1 `/global/event` route, which is the one the desktop subscribes to, wraps its `GlobalBus` listener in a lazy `Stream.callback` that is concatenated *after* `server.connected`, so the listener attaches a moment after the first frame is pulled. The window is tiny and the client's resync-on-`server.connected` covers it, but hush should copy the eager pattern, not this one | `.../handlers/event.ts:29-33`, `packages/server/src/handlers/event.ts:31-35`; lazy case `.../handlers/global.ts:25-47` |
| Heartbeats | v1: JSON `server.heartbeat` every 10 s; v2: SSE comment every 15 s | `.../handlers/global.ts:25-57`, `server/src/handlers/event.ts:37` |
| Proxy hygiene | `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`; compression middleware skips streams | `.../handlers/event.ts:63-85`, `middleware/compression.ts:6-12,52-54` |
| Back-pressure | v2: a 256-entry dropping queue that **fails the stream** on overflow; the client reconnects and refreshes | `packages/core/src/event.ts:152-164` |
| Durable resume (v2) | `GET /api/session/:id/event?after=seq`: subscribe a `PubSub.sliding(1)` wake first, read history, re-read after the last seq on each wake | `packages/core/src/event.ts:565-604` |

The sliding(1) wake is the most transferable server idea: no gap is possible (subscription precedes the
read), no duplicates (strictly after the last delivered seq), and **constant memory per subscriber**
(1,000 commits coalesce into one wake and one batched read).

### 4.6 Client ingest pipeline

All in `createServerSdkContextBase` (`packages/app/src/context/server-sdk.tsx:187-373`):

| Concern | Mechanism | Lines |
|---|---|---|
| Deferred start | The stream opens after the first paint (rAF, then `setTimeout(0)`) | `server-sync.tsx:633-648` |
| Single loop | Each `start()` takes a new generation; a superseded loop can never run alongside | `:263-268,307` |
| Per-attempt abort | One `AbortController` per attempt, linked to the context's master signal | `:269-273,319-334` |
| Reconnect | Fixed 250 ms, no backoff or jitter (a weakness) | `:220,307-308` |
| Error logging | Once per failure streak | `:293-301` |
| bfcache | `pagehide` stops, `pageshow` (persisted) restarts | `:162-165,325-328` |
| Enqueue | Coalesce key `message.part.updated:<dir>:<messageID>:<partID>`; if the **last** queued event has the same key it is replaced in place | `:59-77` |
| Coalesce | Adjacent deltas with the same `(dir, messageID, partID, field)` concatenate; anything in between is a barrier | `:79-139` |
| Flush | Leading edge: a timer for `max(0, 16 - (now - last))` ms; first token after a pause flushes on the next macrotask | `:247-251` |
| Batch | Swap two arrays (no allocation), coalesce, emit every event inside **one `batch()`** | `:227-245` |
| Yield | In the read loop, `await wait(0)` whenever 8 ms have passed, so buffered chunks cannot starve timers and paint | `:289-291` |
| Final flush | On run end and on cleanup, so nothing is stranded | `:310-314,333` |

Coalescing is **adjacent-only by design**: commit `3d072112c` replaced an older whole-window coalescer
that could reorder a snapshot past a removal. Tests pin barrier preservation, order preservation, and
that edge-triggered `session.status` (retry → busy) is never coalesced (`server-sdk.test.ts:88-196`).

### 4.7 The central store and reducers

One normalized store per server (`createServerSession`, `packages/app/src/context/server-session.ts:188-1425`):

```
info[sessionID]  session_status[sessionID]  permission[sessionID]  question[sessionID]
message[sessionID]: Message[]   sorted by time.created + id
part[messageID]: Part[]         sorted by part.id
part_text_accum_delta[partID]   accumulated delta text (the render source while streaming)
```

Non-reactive bookkeeping (inflight dedupe, optimistic items, per-load trackers, tombstones, delta bases,
LRU sets, pins, generations) lives in plain `Map`s so it never triggers renders (`:211-241`).

- **`message.updated`**: binary-search by `messageKey`; `reconcile(info)` at the index or one splice
  insert (`:1030-1062`). A child session's first message creates its array, so a child transcript builds
  up even when nobody is viewing it.
- **`message.part.updated`**: skip never-rendered parts (`patch`, `step-start`, `step-finish`); drop a part
  whose message is unknown unless a page load is in flight (orphan guard, `:1100-1113`); clear the delta
  accumulator because the full snapshot supersedes it; binary-search upsert (`:1094-1151`).
- **`message.part.delta`** (the hot path): drop if the part is unknown; record the delta base on first
  use; `part_text_accum_delta[partID] += delta`; append in place with `produce` (`:1190-1232`). Only that
  part's `text` signal fires.
- **Unknown session id** on any event: `resolve(id)` fetches the info once, deduped and
  generation-guarded (`:987-997,304-335`). This is how a brand-new child gets its title and `parentID`.
- Directory stores apply events with `sessionContent: false`, so message events are applied exactly once
  (`server-sync.tsx:609`); a `Proxy` presents one `sync().data` object over both stores
  (`context/directory-sync.ts:11-46`).

### 4.8 Resume and recovery

- **The seq is on the wire, but the UI ignores it.** In v1, `EventV2Bridge` re-emits every durable event
  a second time as a `{type: "sync", syncEvent: {id, type, seq, aggregateID, data}}` envelope on the
  global bus (`packages/opencode/src/event-v2-bridge.ts:35-60`). The desktop client drops these
  (`packages/app/src/context/server-sdk.tsx:284`) and so does the TUI (`packages/tui/src/context/event.ts:14-16`);
  only the control plane uses them, to replay events idempotently into remote workspaces
  (`packages/opencode/src/control-plane/workspace.ts:401-410`). So OpenCode *could* resume by seq; its UI
  chose resync instead. hush's per-bot cursor is the path OpenCode's UI did not take.
- **No cursor in v1 or the v2 live stream (as consumed by the UI).** After a reconnect the first event is `server.connected`;
  the client re-bootstraps global data and every *active* directory through a deduplicated refresh queue
  (2 at a time, ticked, `global-sync/queue.ts:8-87`), with a 1.5 s "recently booted" guard against a
  double bootstrap (`server-sync.tsx:536,546-571`).
- **What resync does not heal:** the open session's messages. Healing comes from the next full-part
  snapshot, a forced refresh when a cached session older than 15 s is opened (`pages/session/timeline/model.ts:19-41`),
  and page-fetch reconciliation.
- **Snapshot-versus-live (`MessageLoadState`).** While a page fetch is in flight, live events mark
  `touchedMessages`, `removedMessages`, `touchedParts`, `deltaParts`, and more (`server-session.ts:87-100`).
  `reconcileFetched` lets the live state win for any touched identity, deletes removed ids, and keeps
  retained items (`:151-184`). Tombstones outlive the event so a stale page cannot resurrect content.
- **The delta prefix rule** (`:632-645`): keep accumulated text only when the fetched text starts with the
  recorded base and the accumulated text starts with the fetched text. A mid-stream refresh therefore
  never visibly rewinds.
- **Generation tokens** drop responses that land after a session was evicted (`:235-241,758,796`).

**Weaknesses** (do not copy): the client heartbeat watchdog was removed in `e59ba24b8`, so a half-open
connection is detected only when the OS reports it; 250 ms fixed reconnect hammers a dead server;
v2's `bootstrapDirectory` skips status reload, so a missed `execution.succeeded` can leave a session
"busy" (`global-sync/bootstrap.ts:388-389`); and all of the reconciliation machinery (~1,400 lines) exists
because the volatile stream and the paged REST snapshot share no ordering token. **hush's seq cursor
avoids most of it.**

### 4.9 Optimistic sends, status seeding, memory bounds

- **Optimistic user message:** mint ascending ids, insert and set `busy` in one `batch` (`components/prompt-input/submit.ts:154-157`);
  confirm by any of three paths (message event, part event even before its message, or a fetched page);
  rollback removes only unconfirmed parts (`server-session.ts:1322-1378`). Unconfirmed items are spliced
  into every fetched page so a refresh never makes the bubble flicker.
- **Status seeding** fills gaps only: `seedActiveSessionStatuses` never overwrites a status an event
  already wrote (`server-sync.tsx:168-177`).

| Bound | Value | Where |
|---|---|---|
| Sessions with cached content | 40 (LRU) | `global-sync/session-cache.ts:5` |
| Never evicted | pinned, inflight, loading, optimistic, pending permission/question, non-idle | `server-session.ts:513-530` |
| Session info | 2,048, keeping the **whole parent chain** of protected sessions | `server-session.ts:32,260-302` |
| Directory stores | 30, 20 min idle TTL | `global-sync/types.ts:132-133` |
| Message window | 20 initial, 200 per older page | `server-session.ts:30-31` |
| Session list | `limit` + recent roots (4 h) + children of kept roots | `global-sync/session-trim.ts:33-57` |

### 4.10 One reply, end to end (v1)

1. Submit mints `msg_U` and part ids, sets busy and inserts optimistically in one `batch`.
2. Server persists `U`, publishes `message.updated(U)` and part updates, `session.status(busy)`, creates
   assistant `A`, and at `text-start` writes an empty text part `T`.
3. Each bus event becomes an SSE `data:` block; the client enqueues and schedules a flush.
4. Flush 1 (one batch): `U` confirmed, `A` inserted after it, `T` inserted. An empty assistant turn
   renders with a streaming indicator.
5. Dozens of `message.part.delta(T)` arrive within 16 ms; the reader yields every 8 ms.
6. Flush N merges them into one delta; `apply` appends in place; only `T`'s text signal fires.
7. The text component reads the accumulator; `PacedMarkdown` reveals large bursts in 24 ms steps.
8. A `task` tool creates child `C`; `C`'s events stream into `message[C]` in parallel.
9. `text-end` sends the full text; the accumulator is cleared; nothing visibly changes.
10. `message.updated(A)` with `time.completed`, then `session.status(idle)`: the composer re-enables.

### 4.11 Hush today

| Aspect | hush | Evidence |
|---|---|---|
| Event log | Per-bot seq allocated by incrementing `Bot.nextEventSeq` in a Postgres transaction: every event takes the bot row lock, and message and event seqs contend on the same row | `hush:packages/db/src/repos.ts:724-748,818-838` |
| Replay + tail | Subscribe first, replay `listSince(cursor)`, dedupe by seq, 15 s heartbeat; **sound design** | `hush:packages/core/src/events.ts:53-103` |
| Subscriber buffer | Unbounded array per subscriber | `hush:packages/core/src/events.ts:61-66` |
| Token deltas | `progress` written durably every 50 ms and awaited in the model loop, pruned at settle; disabled in production | `hush:packages/core/src/executor.ts:49,514-547,569`; `hush:apps/api/src/app.ts:282-284` |
| Cursor-0 bug | `chat.get` returns `cursor: 0` while a run is active, so opening a busy chat replays the bot's entire durable history, including every historic `message.created` with content | `hush:packages/core/src/chat.ts:99-100` |
| Model events | `text`, `tool.called`, `tool.completed`, `done`, `error`; reasoning and tool-input deltas dropped | `hush:packages/adapters/src/model-runtime.ts:114-115`, `hush:packages/core/src/agent.ts:58-69` |
| Client reducer | Pure and framework-agnostic, with a seq guard; returns a new `ChatState` per event | `hush:apps/web/src/lib/chat-store.ts:183-343` |
| Client loop | Cursor resume, 45 s idle timeout, 250 ms → 5 s backoff, terminal on auth errors; **sound** | `hush:apps/web/src/lib/chat-subscription.ts:27-84` |
| Render cost | Each event `setLoaded`s `Home`; only a `memo` comparator shields the transcript; drafts in `Home` mean every keystroke re-renders the sidebar | `hush:apps/web/src/screens/Home.tsx:268,296-302,1971-1973` |
| Busy send | `CONFLICT`; composer disabled; no follow-up queue | `hush:packages/core/src/chat.ts:211`, `hush:apps/web/src/MessageComposer.tsx:61-70` |
| History to the model | Text-only, unbounded, no tool turns, no compaction | `hush:packages/core/src/executor.ts:173,188-196` |
| Transport | oRPC event iterator over SSE; 5 s comment keepalive; session re-validated every 15 s | `hush:apps/api/src/router.ts:562-577`, `hush:apps/api/src/session-watch.ts:15-39` |

**Verdict:** keep hush's durable seq log, subscribe-before-replay, idempotent `clientNonce` sends and the
client resubscribe loop. Adopt OpenCode's live-only deltas, part model, boundary persistence, status
channel, client frame batching and normalized store.

---

## 5. Timeline rendering performance

### 5.1 From socket to pixels

```
SSE → enqueue/coalesce (server-sdk.tsx:59-77) → 16 ms flush + batch() (:218-252)
  → reducer: part_text_accum_delta[partID] += delta; part.text += delta (event-reducer.ts:364-383)
  → model: messages, userMessages (memo, equals: same) (timeline/model.ts:42-57)
  → projection: constructSessionMessageRows → reuseTimelineRows(prev, next) (projection.ts:32-46)
  → createVirtualizer(count) → <For each={virtualRowKeys()}> (message-timeline.tsx:416-456,1834)
  → MessagePart (Dynamic) → TextPartDisplay reads accum[partID] → PacedMarkdown → worker → DOM patch
```

A token changes only the accumulator key and the part's `text`. The projection reads `text` only for
reasoning headings and synthetic comment parts (`timeline/rows.ts:196,332-333`), so a plain text delta
usually does not even re-run it; when it does re-run, the reconciler hands back the previous `rows`
array, so the virtualizer, the row `<For>` and every row component see no change. **The only DOM work is inside the one streaming
markdown component.**

### 5.2 Rows and projection

- Nine typed row kinds (`TurnGap`, `CommentStrip`, `UserMessage`, `TurnDivider`, `AssistantPart`,
  `Thinking`, `DiffSummary`, `Error`, `Retry`) with structural equality and stable string keys
  (`pages/session/timeline/timeline-row.ts:7-79`).
- `constructMessageRows` groups a user message with its assistant messages, collapses consecutive read
  and search tools into one "context" group, shows `Thinking` only while busy with no parts yet, and
  shows `DiffSummary` only when idle so it never pops in mid-stream (`rows.ts:36-232`).
- `reuseTimelineRows` returns previous row instances when equal and the previous array when every row is
  reused; context groups keep their key across splits and merges so their open state and measurement
  survive (`row-reconciliation.ts:6-56`, tests `projection.test.ts:20-95`).

### 5.3 Virtualization (TanStack `solid-virtual`, hardened)

| Option | Value | Why |
|---|---|---|
| `getItemKey` | row key (or `removed:<i>`) | Measurements follow logical rows; a ResizeObserver can report a just-removed row |
| `estimateSize` | 60 px | Only for never-measured rows |
| `initialMeasurementsCache` | per-session snapshot, LRU 16 | Revisits lay out with real heights |
| `initialOffset` | `MAX_SAFE_INTEGER` when anchored to bottom | Start at the latest message; safe only with the clamp patch |
| `anchorTo: "end"`, `followOnAppend`, `scrollEndThreshold: 80` | | Keep the end pinned within 80 px |
| `paddingEnd` | 64 | Room under the last row |
| `rangeExtractor` | default + staged overscan + **active row** + resize-pinned rows | See below |
| `scrollToFn` | set content height **before** scrolling | The browser must not clamp the anchor to the old height |

Source: `message-timeline.tsx:411-552`. Further mechanisms:

- **Patched range calculation** (`patches/@tanstack%2Fvirtual-core@3.17.3.patch`): clamps the offset into
  range; without it the bottom-anchored first frame computes an empty range (a blank first frame).
- **Staged overscan**: 6 rows on cold or cached mounts, raised to 20 two frames later (`:412,510-520`).
- **Active-row pinning**: the streaming row is always rendered, so scrolling away never disposes its
  markdown worker state (`:448-452`).
- **Resize pinning**: if a row grows by more than a viewport, every visible row stays in range for two
  frames, preventing a blank flash (`:468-490`).
- **Scroll adjustment** only for rows above the viewport, and not at all while anchored (`:491-495`).
- **Bottom re-pin** in a microtask once per resize burst, before paint (`:458-467`).
- **Async placeholders**: diff/file rows keep `min-height` from the cached measurement until their worker
  reports rendered (`:1245-1292`).
- **Reattach-aware offset observer** for scroll elements detached and reattached across routes
  (`timeline/observe-element-offset.ts`).
- **Prepend anchoring** when loading history: record the first visible row key and offset, correct
  `scrollTop` for up to 180 frames or until 30 stable frames, cancel on any user input (`:351-409,575-630`).

### 5.4 Stick-to-bottom that never fights the user

`createAutoScroll` (`packages/ui/src/hooks/create-auto-scroll.tsx`) plus a gesture gate in the page:

- Self-scroll recognition: before each programmatic scroll, record target and time; a scroll event within
  2 px of the target in the next 1.5 s is the app's own (`:37-64`).
- Follow with `scrollTop = scrollHeight`, never smooth scrolling (smooth chases growing content).
- A ResizeObserver on the content re-pins after layout and before paint (`:172-187`).
- `overflow-anchor: none` on the scroller and message containers so browser anchoring does not fight app
  anchoring.
- **Gesture gate:** wheel, touch, pointer drag and scroll keys stamp a time; only scroll events within
  250 ms of a gesture can un-pin (`pages/session.tsx:879-892`, `message-timeline.tsx:575-640`).
- Nested scrollables opt out with `data-scrollable`, chaining only at their boundary
  (`pages/session/message-gesture.ts:7-21`).
- "Jump to latest" appears beyond `max(400, clientHeight)`, rAF-coalesced, writing the store only on
  change (`session.tsx:1518-1545`).
- Composer dock resize re-pins if the user was within `10 + delta` px of the bottom (`session.tsx:1944-1965`).

### 5.5 Streaming markdown

| Stage | Mechanism | Where |
|---|---|---|
| Pacing | Suffixes of 512 chars or fewer render now; larger jumps reveal 2-256 chars every 24 ms, snapped to whitespace/punctuation | `message-part.tsx:252-347` |
| Projection | `marked.lexer` the whole text; every top-level token before the last is a **frozen** block, the last is the live tail | `markdown-stream.ts:53-86` |
| Heal | The live tail goes through `remend(text, { linkMode: "text-only" })` so half-written `**bold` or links do not flicker | `:49-51` |
| Code fast path | Appending to an open fence skips re-lexing (O(delta)) | `:106-121` |
| Worker | Parsing, KaTeX and Shiki off-thread; one request in flight and one queued per block key, newest wins on both sides | `markdown-worker-transport.ts`, `markdown-worker-queue.ts` |
| Streaming code | `ShikiStreamTokenizer` returns stable and unstable tokens; the DOM appends only new spans | `markdown.worker.ts:93-132`, `markdown.tsx:635-706` |
| Cache | Rendered blocks cached by `(partID, index, mode)` with raw-text equality, LRU 200 | `markdown-cache.tsx:11-53` |
| DOM patch | Per-block `morphdom`; copy-button hosts excluded; selection and hover survive | `markdown.tsx:589-633` |
| No blank frames | Synchronous `initialResult` from cache; `pendingBlocks` reuses compatible previous blocks while waiting | `markdown.tsx:333-358,556-583` |

**Hush difference to preserve:** OpenCode renders `marked` HTML and sanitizes it with DOMPurify, allowing
images and links. hush's renderer builds elements, keeps raw HTML as text and renders images as alt text,
so a message can never make the app fetch anything (`hush:apps/web/src/lib/markdown.tsx:4-12`). Port the
block, cache, heal and paced-reveal ideas onto hush's renderer, not OpenCode's HTML pipeline.

### 5.6 Parts, tools and indicators

- A registry maps part and tool types to components rendered with `<Dynamic>`
  (`packages/session-ui/src/components/message-part.tsx:250,1434-1611`); new tools need no switch edits.
- `BasicTool` defers heavy bodies: after two frames, one per frame, **popped from the end (LIFO)** so the
  bottom of the viewport becomes interactive first (`basic-tool.tsx:47-79`). The timeline does not
  animate collapse height: one measurement and one re-anchor instead of a dozen resize callbacks.
- Tool open state lives in a timeline store keyed by part id, snapshotted with measurements, so rows
  scrolled out and back keep their height and disclosure state (`message-timeline.tsx:411,542-546`).
- Shell output is a bounded 240 px `data-scrollable` region: a 10,000-line output never changes the row
  height beyond 240 px.
- `TextShimmer` renders text twice in one grid cell and animates a `background-clip: text` gradient
  (paint-only), with a 220 ms deactivation delay so fast tools do not strobe. `TextReveal` grows only
  wider and waits for `document.fonts.ready`.
- The active turn is `aria-hidden` while streaming so screen readers are not flooded
  (`message-timeline.tsx:1171-1174`).
- `content-visibility: auto` is used on messages but turned off inside virtual rows, because skipped
  elements report wrong sizes to measurement (`file.css:5-7`).

### 5.7 The composer stays responsive

The prompt dock is a sibling of the scroller (`session.tsx:2061-2125`); it reads its own per-session
store, which the streaming reducer never writes. The editor is an uncontrolled `contenteditable`: input
handlers set a `mirror.input` flag so DOM-originated changes do not re-render the editor, with an IME
composition guard (`components/prompt-input.tsx:847-871,973-1020`). Height is bounded to 240 px. While
busy, a submit can be queued as a follow-up and sent automatically when idle (`session.tsx:1777-1800,1928-1941`).

### 5.8 Hush today

`hush:apps/web/src/ChatThread.tsx` is a non-virtualized list with custom `memo` comparators; it shows a
`ThinkingLine` while live and never renders `liveText` (`:115-124`). Stick-to-bottom is a 48 px "stuck"
heuristic plus a ResizeObserver (`:44-79`). `ChatImage` already reserves `aspect-ratio` and lazy-loads
(`hush:apps/web/src/ChatImage.tsx:83-102`), which is better than OpenCode's inline-image handling, and
`ActivityMark` is already CSS-only. Opening a 480-message chat runs markdown 240 times
(`hush:apps/web/src/chat-stream-rendering.test.tsx:222-284`).

---

## 6. Agents and sub-sessions

### 6.1 An agent is data

`Agent.Info` (`packages/opencode/src/agent/agent.ts:35-55`): name, description (what the parent model
reads when choosing), `mode: "primary" | "subagent" | "all"`, `hidden`, a permission ruleset, and optional
model, prompt, temperature, steps and colour. Behaviour differences come almost entirely from the
permission ruleset and the system prompt.

| Agent | Mode | Key permission deltas |
|---|---|---|
| `build` | primary (default) | `question: allow`, `plan_enter: allow` |
| `plan` | primary | edits denied except plan files; may delegate only to `explore` |
| `general` | subagent | `todowrite: deny` |
| `explore` | subagent | everything denied, then read/search/web tools allowed |
| `compaction`, `title`, `summary` | hidden primary | everything denied (runtime helpers) |

The permission engine is ordered rules with **last match wins, default `ask`**
(`packages/opencode/src/permission/index.ts:28-38`). In practice the built-in agents start from a
`"*": "allow"` base with `doom_loop`, `external_directory` and `.env` reads set to `ask` and `question`
denied (`packages/opencode/src/agent/agent.ts:120-136`); only `build` re-allows `question`
(`:142-151`), which is why subagents can never question the user. A tool whose last rule is `"*": deny` is never even
offered to the model (`permission/index.ts:204-214`). The `task` tool's description lists available
subagents **sorted by name**, keeping the tool description byte-stable for provider prompt caching
(`packages/opencode/src/tool/registry.ts:265-277`, asserted in `test/tool/task.test.ts:171-211`).
Subagents cannot ask the user questions and cannot spawn subagents by default.

### 6.1.1 The agent loop: how one turn runs (added in fact-check)

The earlier sections describe the runner and the stream; this is the loop that drives an agent. It is
the same code for a user prompt, a slash-command subtask and a child session.

1. **Entry.** `prompt_async` forks `SessionPrompt.prompt` and returns 204
   (`.../handlers/session.ts:311-329`). `prompt` persists the user message (with the client's id), applies
   per-call tool toggles as a session permission ruleset, then calls `loop`, which is just
   `state.ensureRunning(sessionID, ..., runLoop(sessionID))` (`packages/opencode/src/session/prompt.ts:1052-1071,1343-1346`).
   If the session is already running, the caller simply awaits the current run.
2. **One iteration = one provider call.** `runLoop` (`prompt.ts:1081-1340`) sets status `busy`, then
   **re-reads the compacted history from SQLite on every iteration** (`:1089-1096`). It does not keep a
   conversation in memory. That is why steering works: a user message persisted mid-run is simply
   "the latest user message" next time round.
3. **Exit test** (`:1104-1130`): stop when the last assistant message finished for a reason other than
   `tool-calls`/`unknown`, has no unanswered client-side tool calls (some providers say `stop` while
   still returning tool calls), **and** answers the latest user message (`parentID === lastUser.id`).
4. **Housekeeping before the call.** Step 1 forks title generation and the turn summary in the
   background (`:1133-1139,1253`). Queued `subtask` and `compaction` tasks run instead of a model call
   (`:1144-1159`); if the last finished step's token count overflows the model window, an automatic
   compaction is queued and the loop continues (`:1161-1168`).
5. **Agent, tools and step budget.** The agent named on the user message is looked up each iteration;
   `agent.steps` caps iterations, and on the last allowed step a fixed `MAX_STEPS_PROMPT` assistant turn is
   appended so the model must answer without more tools (`:1170-1179,1281`). Tools are resolved per
   iteration from the agent's and session's rulesets, so a fully denied tool is never offered
   (`SessionTools.resolve`, `:1226`).
6. **The assistant message is created before streaming** with a fresh ascending id and persisted
   (`:1186-1201`), so the client renders an empty assistant turn with a spinner immediately.
7. **Streaming.** `processor.process` runs AI SDK `streamText` for **exactly one step** (no `stopWhen`, SDK
   retries off: `packages/opencode/src/session/llm.ts:280-323`). OpenCode owns the multi-step loop itself,
   so every step's parts are durable before the next provider call. `process` returns `continue`,
   `stop` (a permission was denied or the message errored) or `compact` (`processor.ts:640-693`); retries
   wrap the step and publish `retry` statuses (`:671-684`).
8. **Guards.** Three identical consecutive tool calls raise a `doom_loop` permission ask
   (`processor.ts:29,353-379`); a `content-filter` finish is surfaced as an error instead of a silent idle
   (`prompt.ts:1297-1310`); an interrupt stamps the assistant message as aborted with a completion time
   (`:1203-1211`) and the processor's `cleanup()` settles open parts.
9. **After the loop**, old tool outputs are pruned in the background (`:1338`) and the runner's `onIdle`
   sets status `idle` (`run-state.ts:60-63`), which is what re-enables the composer.

**Why this matters for hush:** the loop is stateless between iterations (DB is the source of truth), one
provider call per iteration, and the run is decoupled from the HTTP request. hush's executor today keeps
the turn in memory and writes one message at the end (`hush:packages/core/src/executor.ts:561-617`); the
S2/S3 recommendations amount to adopting this loop shape.

### 6.2 How a child session is born and run

Three entry points: the model calls `task`; the user types `@explore ...`; or a slash command marked
`subtask` runs the task tool without any parent LLM call (`packages/opencode/src/session/prompt.ts:255-447`).

`TaskTool.execute` (`packages/opencode/src/tool/task.ts:92-359`):

1. **Depth limit**: walk `parentID` to the root; fail if depth ≥ `subagent_depth` (default 1).
2. **Permission** `task:<subagent_type>` unless bypassed.
3. **Resume or create**: reuse `task_id`, or `sessions.create({ parentID, title, agent, permission })`,
   which publishes durable `session.created` carrying `parentID`.
4. **Child permission ceiling** (`agent/subagent-permissions.ts:14-27`): inherit only the parent
   session's `deny` and `external_directory` rules (a hard ceiling), add `todowrite` and `task` denies,
   and persist it on the child row so resume keeps it. The parent *agent's* restrictions do not leak down.
5. **Early link**: `ctx.metadata({ metadata: { parentSessionId, sessionId: child.id } })` updates the
   parent's running tool part **before** the child starts, so the UI can render a clickable card at once.
6. **Run**: the same `SessionPrompt.prompt` used for user messages, with the child's own runner, status,
   seq stream and parts. Started as a `BackgroundJob` keyed by the child id in the registry's own scope,
   not inside the parent's tool fiber (`packages/core/src/background-job.ts:202-247`).
7. **Wait**: the parent tool races `background.wait(child)` against `waitForPromotion(child)`
   (`task.ts:334-337`). Promotion is how a running foreground child is moved to the background: the
   experimental `sessionBackground` handler promotes every running, non-background `task` job whose
   `parentSessionId` is the given session (`POST /experimental/session/:sessionID/background`, `.../handlers/experimental.ts:159-172`, flag-gated); the parent's tool then
   returns a "running in background" result and the completion is injected later (step 10). The tool
   executes inside the AI SDK step after the model has emitted its tool call, so (inference) the provider
   has finished generating that step and no further tokens are pending while the child runs. Parallel
   `task` calls in one step produce parallel child runners.
8. **Result**: only the child's **last text part** returns, wrapped as
   `<task id="ses_..." state="completed"><task_result>...</task_result></task>` (`task.ts:64-79,341-345`).
   Child tool chatter never enters the parent's context. The id doubles as a resumable `task_id`.
9. **Failure containment**: a child failure becomes `Subagent failed (task_id: ...)`, an ordinary tool
   error the parent model can react to (`task.ts:213-224`).
10. **Background mode** (experimental flag): the tool returns immediately; on completion a synthetic
    `<task ...>` message is injected into the parent, waking its loop (`task.ts:227-265`).

### 6.3 Cancellation cascade

```
POST /session/:parent/abort → SessionRunState.cancel(parent)          run-state.ts:77-86
  ├ cancelBackgroundJobs(parent): frontier = {parent}; repeatedly cancel every running job whose
  │   id, metadata.sessionId or metadata.parentSessionId is in the frontier (transitive)   :111-143
  │     └ job scope closes → runTask interrupted → onInterrupt(cancel(child))           task.ts:296
  └ parent fiber interrupted → task tool release cancels child + job again          task.ts:347-351
```

Every cancel is idempotent, so the belt-and-braces paths are safe. Cancelling a child alone resolves the
parent's wait as `cancelled`: only that tool call fails and the parent continues. Deleting a session
cancels its jobs and removes children first (`session.ts:606-627`).

### 6.4 Permissions raised by children

A child's tool asks with the **child's** `sessionID` and suspends its fiber; nothing on the server
forwards it. Bubbling is a client concern: `sessionTreeRequest` BFS-walks from the viewed session through
its descendants and returns the first pending request (`pages/session/composer/session-request-tree.ts:3-34`),
so a blocked subagent is answerable from the parent view. Auto-accept walks the other way, from child up
through its ancestors, nearest explicit setting wins (`context/permission-auto-respond.ts:22-60`).
Reject auto-rejects the other pending requests of the same (child) session only.

### 6.5 Why parent and child stream together without errors

| Failure it prevents | Mechanism | Where |
|---|---|---|
| A child delta mistaken for parent text | Every event carries its own `sessionID` and `messageID`/`partID`; there is no implicit "current run" on the wire | `packages/schema/src/v1/session.ts:590-642` |
| Two runs racing on one buffer | Keyed stores: `message[sessionID]`, `part[messageID]`, `part_text_accum_delta[partID]`; no shared live-text buffer, no global "isStreaming" | `server-session.ts:196-210` |
| Interleaved deltas merged together | Coalescing keys include message and part id and merge only **adjacent** events | `server-sdk.tsx:59-139` |
| N streams costing N renders per token | All events of a 16 ms window apply in one `batch()` | `server-sdk.tsx:227-246` |
| Ordering conflicts between runs | Per-session aggregate seq and one serialized runner per session; across sessions order is irrelevant by construction | `packages/core/src/event.ts:216-290`, `runner.ts:115-138` |
| A dropped delta corrupting text | Deltas are ephemeral; the next full `message.part.updated` replaces the text and clears the accumulator | `server-session.ts:1127-1149` |
| Orphan parts filling the store | Parts without a known message are dropped outside page loads | `server-session.ts:1100-1113` |
| Opening a child mid-run overwriting live data | Touched-set reconciliation, tombstones and the delta prefix rule | section 4.8 |
| A global "busy" flag confused by two runs | Per-session status; the parent stays busy while awaiting, the child flips independently | `server-session.ts:1025-1028` |
| A running child evicted mid-stream | Busy, pinned, loading, optimistic and permission/question-pending sessions are never evicted from the 40-entry content LRU (`server-session.ts:513-535`). **Ancestors are kept only in the 2,048-entry session-info cache** (lineage, titles), not in the content cache (`:260-302`); a parent awaiting a child is itself `busy`, so in practice it is protected too | `server-session.ts:260-302,513-535` |
| Late async results written into the wrong view | Generation and ownership tokens | `server-session.ts:235-243`, `session-ownership.ts` |
| Two prompts into one session | The child composer is disabled; `ensureRunning` joins rather than double-starts | `session-composer-region.tsx:142-161`, `runner.ts:119-122` |
| Child chatter polluting the parent | The parent model sees only the child's final text | `task.ts:224` |
| A parent idle while a child writes into it | Transitive, idempotent cancellation | section 6.3 |
| A new child unknown to the client | Unknown session ids trigger a deduplicated `resolve()` of info and lineage | `server-session.ts:987-997` |

### 6.6 Child-session UX

- **Parent timeline**: a compact task card (agent name in the agent's colour, description, spinner while
  running, open icon). The child's stream is **not** inlined, so the parent's rows never grow with a
  child's tokens (`packages/session-ui/src/components/message-part.tsx:1978-2083`).
- **Child view**: its own route and timeline with a `Parent / Child` breadcrumb; the composer is replaced
  by "back to parent"; title editing and share are disabled (`message-timeline.tsx:303-332,1395-1410`).
- **Tabs**: navigating to a child always opens the **root** session's tab (`pages/session.tsx:246-264`).
- **Sidebar**: only the active path nests under its root (`pages/layout/sidebar-items.tsx:174-177,270-276`).
- **Notifications** ignore child sessions, so five subagents finishing do not produce five pings
  (`context/notification.tsx:337-346`).

### 6.7 Hush today

- A "task session" is a child **bot** with `parentBotId`, created by the owner from the sidebar
  (`hush:packages/core/src/services.ts:186-233`), up to `BOT_SESSION_LIMIT = 20` per parent, no nesting.
- It shares the parent's machine with its own screen (`hush:packages/core/src/computer.ts:70-83`) and has
  separate messages, runs, locks and stream. Streams cannot collide, because the client subscribes to one
  bot at a time.
- There is no runtime link: the parent cannot spawn or await a child, stop does not cascade, and the
  parent's UI learns child status only by polling `chat.previews` (3 s while something works,
  `hush:apps/web/src/screens/Home.tsx:91-93,693-758`).
- `AgentRuntime` has no agent profiles, modes or permission rulesets (`hush:packages/core/src/agent.ts:11-69`).

---

## 7. Schedules

**OpenCode has no in-product scheduler.** The desktop app, the server and the TUI have no config key,
tool, endpoint or UI for timed or recurring prompts, and the background job registry is explicitly
process-local and non-durable (`packages/core/src/background-job.ts:113-119`).

**Scheduled runs do exist, but the scheduler is outsourced to GitHub Actions.** The documented OpenCode
GitHub Action accepts `schedule` (cron) and `workflow_dispatch` triggers (`packages/web/src/content/docs/github.mdx:124-163`).
`opencode github run` treats them as "repo events" with no issue, PR or actor
(`packages/opencode/src/cli/cmd/github.handler.ts:151,397-425`). It checks out a `schedule-*` (or
`dispatch-*`) branch, runs one headless session with the workflow's required `prompt`, and, if the tree is
dirty, commits, pushes and opens a PR "Triggered by scheduled workflow"; otherwise the response only goes
to the job log (`:523-558`). OpenCode dogfoods this: `.github/workflows/docs-update.yml` runs the action
every 12 hours. The ecosystem docs also list a community `opencode-scheduler` plugin that uses
launchd/systemd cron (`packages/web/src/content/docs/ecosystem.mdx:45`). Either way the trigger lives
outside OpenCode, there is no run history, missed-run handling or overlap protection inside the product,
and each fire is a fresh session.

Every timed mechanism in the codebase (only the first is user-facing):

| Kind | Where |
|---|---|
| GitHub Action `schedule` / `workflow_dispatch` mode (user-facing, external cron; see above) | `packages/opencode/src/cli/cmd/github.handler.ts:151,397-558`, `github/action.yml` |
| Six GitHub Actions cron workflows (stale issues/PRs, docs update via OpenCode itself, model and stats snapshots) | `.github/workflows/close-issues.yml`, `docs-update.yml`, `models-snapshot.yml`, ... |
| Hourly maintenance loops (snapshots, truncated tool output, tool-output store, model catalogue refresh) | `packages/opencode/src/snapshot/index.ts:760-765`, `packages/opencode/src/tool/truncate.ts:143-148`, `packages/core/src/models-dev.ts:255-258` |
| Desktop updater check every 10 minutes, `unref()`'d and cleared on quit | `packages/desktop/src/main/index.ts:314-318` |
| Provider retry scheduling, surfaced as a `retry` status with an absolute `next` | `packages/opencode/src/session/retry.ts:26-31` |
| Experimental background subagents (fire and notify, not time-based) | `packages/opencode/src/tool/task.ts:227-265` |
| Stats daemon that resumes its cadence from the last completed pass, capping a crash loop at one pass per interval | `packages/stats/server/src/stat-sync.ts:42-44` |

**hush is ahead.** It has a real scheduler: a 30 s non-overlapping, `unref()`'d ticker
(`hush:apps/api/src/scheduler.ts:1-28`); DST-correct `nextOccurrence` (`hush:packages/core/src/schedules.ts:49-124`);
a compare-and-set claim on `nextRunAt` that is safe across processes; a 1 h "missed" grace and a 10 min
"busy" retry; a deterministic `clientNonce` (`sched:<id>:<dueAt>`) so a repeated fire replays rather than
duplicates; and per-schedule run options (`freshStart`, `useComputer`, `effort`).

Lessons to apply from OpenCode:

1. Route a scheduled turn through the same **admission** path as a user prompt (OpenCode v2's
   admit → wake), so it inherits queueing, steering and cancellation semantics.
2. Consider running scheduled work as a **delegated child session** of the bot that reports its result
   back, like OpenCode's background inject, so the main conversation stays clean.
3. When busy, prefer **queue** over **skip** once follow-up queueing exists (section 12, S5).
4. Use the stats daemon's crash-loop-safe cadence for any new periodic job.
5. OpenCode's GitHub-Action mode shows the useful output contract for unattended runs: no human to ask
   (no questions, no actor), a dedicated branch or thread per fire, and a result that lands somewhere
   reviewable. For hush that means scheduled turns should run with owner-question and takeover paths
   denied (like OpenCode's subagent ceiling) and post their result to the bot's chat as one message.

---

## 8. Updates: state machine, popup UX, install flow, channels

### 8.1 Map of the moving parts

```
CI (.github/workflows/publish.yml)                       Client (packages/desktop)
 version job: changelog → draft release                   main: setupAutoUpdater → controller
 build matrix: dmg + zip + latest*.yml per arch            start() at boot, check() every 10 min
 publish: upload assets (draft) → merge latest*.yml        state pushed over IPC "updater-state"
          → tag → gh release edit --draft=false ────────▶  preload: one listener, fan-out, replay
                                                           renderer: signal → titlebar pill / toast
 console: /changelog.json from release bodies ◀─────────   next launch: What's New dialog
```

### 8.2 Main-process configuration (`packages/desktop/src/main/updater.ts:13-61`)

| Setting | OpenCode | Effect |
|---|---|---|
| `logger` | electron-log | Library logs in app logs (hush must not; see 8.9) |
| `channel` | `latest` | Beta is a different repo, not a channel |
| `allowPrerelease` | false | GitHub provider uses `/releases/latest`, which ignores drafts |
| `allowDowngrade` | true | Re-marking an older release "Latest" rolls clients back (inferred intent) |
| `autoDownload` | false | The controller downloads inside one state transition |
| `autoInstallOnAppQuit` | false | Install is always an explicit user action |
| Enabled | `app.isPackaged && CHANNEL !== "dev"` | `constants.ts:7` |

### 8.3 The controller state machine (`updater-controller.ts:19-95`)

States, defined once in the shared app package (`packages/app/src/updater.ts:3-11`):
`disabled`, `idle`, `checking`, `downloading{version, percent?}`, `ready{version}`, `up-to-date`,
`installing{version}`, `error{message}`.

```
idle ─check─▶ checking ─none─▶ up-to-date
                 ├─found─▶ downloading ─ok─▶ ready ─install─▶ installing ─▶ (exit)
                 └─throw─▶ error               ▲                  │
                                               └── stop() failed / quitAndInstall returned
```

- **`check()`**: returns at once when disabled or already `ready` (ready is sticky for the session);
  **coalesces** concurrent callers onto one pending promise; on a newer version it downloads immediately,
  persists `{version}`, and moves to `ready`. Any throw becomes `error` and the promise **resolves**, so
  callers branch on state instead of catching.
- **`start()`**: clears a persisted record whose version is now running (it was installed), then checks.
  A relaunch after "Not yet" reaches `ready` quickly because electron-updater revalidates its cached
  download by sha512 instead of re-downloading.
- **`install()`**: only from `ready`; `installing` → stop the sidecars → `quitAndInstall()`; on failure,
  back to `ready` and rethrow. On macOS `quitAndInstall()` returns before the app exits, which is why it
  also returns to `ready` when the call returns. **Risk:** the sidecar is already stopped at that point
  and nothing restarts it if Squirrel then fails.
- **Testable by design:** the electron-updater backend (`checkForUpdates`, `downloadUpdate`,
  `quitAndInstall`) and `stop` are injected; six `bun:test` cases cover the happy path, relaunch
  revalidation, clearing an installed target, coalescing and both install-failure modes
  (`updater-controller.test.ts`).
- **History lesson:** commit `9b4d5b039` replaced per-renderer TanStack Query polling with this
  main-process controller. Do not let renderers own update state.

### 8.4 Triggers

| Trigger | Behaviour |
|---|---|
| Boot | `void updater.start()`, concurrent with sidecar startup; never blocks first paint |
| Every 10 min | `setInterval(check)`, `unref()`'d, cleared on `will-quit`; no backoff or jitter |
| Settings → "Check now" | Toast "You're up to date" or the raw error message |
| App menu → "Check for Updates…" | Native dialogs; appears only **after the whole download** (a UX gap: no interim feedback) |
| Crash page | "Check for updates" / "Update to {{version}}" |

### 8.5 Transport to the UI

- Main: `updater-subscribe/unsubscribe/check/install` plus the `updater-state` push; subscriptions keyed by
  `webContents.id` with replace-on-reload and delete-on-destroy (`ipc.ts:83-96`).
- Preload: one `ipcRenderer.on` listener attached **before** `invoke("updater-subscribe")`, because main
  pushes the current state synchronously during that invoke; last state cached and replayed
  (`preload/index.ts:39-58`).
- Renderer: a module-level Solid signal defaulting to `disabled`, exposed as
  `platform.updater = { state, check, install }` (`renderer/index.tsx:63-64,237-241`); on web it is
  `undefined` and every surface hides.

### 8.6 The "popup": UI surfaces

| Surface | Behaviour | Where |
|---|---|---|
| **Titlebar pill** (new layout, primary) | Exists only in `ready`/`installing`. A 20 px accent circle with a down arrow widens to 68 px on hover or focus to read "Update" (150 ms ease-out); tooltip "Update {{version}}"; one click installs; spinner and `aria-busy` while installing; `motion-reduce` disables the motion | `packages/app/src/components/titlebar.tsx:124-135,608-646` |
| **Persistent toast** (legacy layout) | "Update available" / "A new version of OpenCode ({{version}}) is now available to install." with "Install and restart" / "Not yet"; dismissed when state leaves `ready`; "Not yet" is not persisted | `packages/app/src/pages/layout.tsx:2259-2261,2412-2444` |
| **Settings → Updates** | One button whose label and action come from a pure `updaterAction(state)`; plus a "Release notes" switch | `packages/app/src/components/updater-action.ts:7-51` |
| **Native dialogs** (menu) | "Update {{version}} downloaded. Restart now?" with Restart / Later | `packages/desktop/src/main/updater.ts:63-94` |
| **Crash page** | Check / install escape hatch | `packages/app/src/pages/error.tsx:324-350` |

`updaterAction` is the one source of truth for button copy:

| State | Label | Action |
|---|---|---|
| web / `disabled` | Check now | none (disabled) |
| `checking` | Checking... | none |
| `downloading` | Downloading... | none |
| `ready` | Install and restart | install |
| `installing` | Installing... | none |
| `idle`, `up-to-date`, `error` | Check now | check |

OpenCode **moved from interruptive to ambient**: the new layout shows only the pill. Deliberately absent:
download progress (`percent` is never set), release notes in the prompt (they appear after the update),
"skip this version" on desktop (the TUI has one), and staged rollouts.

Copy patterns: short, sentence case, no exclamation marks; the version goes in the description or
tooltip, not the button; the verb pair "Install and restart" says exactly what happens; the decline is a
soft "Not yet".

### 8.7 Install mechanics and platform caveats

- **macOS needs a zip.** `MacUpdater` throws `ERR_UPDATER_ZIP_FILE_NOT_FOUND` without one
  (`electron-updater@6.8.9 out/MacUpdater.js:81-84`). OpenCode ships `dmg` (first install) + `zip`
  (updates) (`packages/desktop/electron-builder.config.ts:83`).
- **Squirrel.Mac flow:** electron-updater serves the zip from a loopback HTTP server with a random path
  and password; Squirrel verifies that the new bundle satisfies the **running app's designated code
  requirement** (Team ID + bundle id), stages it, then quits and relaunches (`MacUpdater.js:122-258`).
  Authenticity comes from code signing; a compromised feed can serve bad bytes but not foreign code.
  Changing Apple team breaks auto-update for every installed copy.
- **Architecture:** arm64 URLs preferred on Apple silicon; a universal zip suits both
  (`MacUpdater.js:28-35,55-80`). OpenCode builds per arch and merges two `latest-mac.yml` files with
  `scripts/finalize-latest-yml.ts:101-111`; a universal build needs no merge.
- **Quit ordering:** set the quitting flag before `quitAndInstall`, because Electron closes windows
  before `before-quit` (`updater.ts:35-47`).
- **Windows:** NSIS one-click per-user; OpenCode sets `verifyUpdateCodeSignature: false` (do not copy).

### 8.8 Channels, versions, rollouts

- **Channels are separate apps**: prod, beta and dev have different `appId`, product name, userData and
  publish repository, and electron-updater's channel is always `latest`
  (`electron-builder.config.ts:32-42,121-157`). They install side by side and never cross-update. Dev
  builds never update.
- Preview versions are `0.0.0-<channel>-YYYYMMDDHHMM`, fixed width so semver ordering works
  (`packages/script/src/index.ts:26-48`).
- No staged rollout (`stagingPercentage` is never written).

### 8.9 The staging id (resolved discrepancy)

electron-updater 6.8.9 creates a random per-install UUID in `<userData>/.updaterId` and sends it as
`x-user-staging-id` on **every** update-info request (`out/AppUpdater.js:380-391`, set via
`client.setRequestHeaders`), whether or not rollouts are used. It also logs it
(`out/AppUpdater.js:330,518`). App-supplied `autoUpdater.requestHeaders` are merged over it by
`computeFinalHeaders` (`out/AppUpdater.js:333-338`), so the header can be overridden with a constant
value. For hush this is a stable per-install identifier and must be neutralized (section 12, U4). See
Appendix A.

### 8.10 Release pipeline (atomic publish)

1. `version` job: generate the changelog and create a **draft** release with notes
   (`script/version.ts:9-21`).
2. Build matrix (`fail-fast: false`): stable versionless artifact names
   `opencode-desktop-${os}-${arch}.${ext}` keep URLs predictable and avoid spaces (GitHub rewrites spaces
   in asset names, which breaks `latest.yml` URLs) (`electron-builder.config.ts:45`).
3. Publish: upload everything to the draft with `--clobber` (idempotent re-runs), merge per-arch ymls,
   write a Tauri-format `latest.json` so old Tauri installs migrate themselves (a migration bridge),
   assert every yml version matches, tag, then `gh release edit --draft=false`
   (`script/publish.ts:50-70`). GitHub's "latest" ignores drafts, so clients never see a half-uploaded
   release.

### 8.11 Failure handling

| Situation | Behaviour |
|---|---|
| Offline at boot | `error`, silent, retried in 10 min |
| Download interrupted | `error`; next check resumes from the sha512-validated cache |
| Relaunch with an uninstalled download | `start()` re-checks; cache revalidated; `ready` without re-download |
| Renderer reloads | Subscription replaced, state replayed |
| `stop()` fails during install | Back to `ready`, error rethrown to the crash page |
| What's New fetch fails after update | Retried next launch |

### 8.12 Hush's starting point and pitfalls

- `publish: null` writes no `app-update.yml` and no `latest-mac.yml`; the only target is a universal DMG
  with `writeUpdateInfo: false` (`hush:apps/desktop/electron-builder.yml:20-42`).
- The release workflow already does draft → upload → `--draft=false --latest`
  (`hush:.github/workflows/release.yml:150-165`), the atomicity a feed needs.
- **The pet would block `quitAndInstall`:** it cancels `close` unless `quitting` is already true
  (`hush:apps/desktop/src/main.ts:214-217`). Set `quitting = true` and save the pet position first.
- **The default zip name contains a space** ("Hush bot"), which breaks update URLs; set a space-free
  `mac.artifactName`.
- **electron-updater logs to `console` by default**, including the staging id; set `logger = null`.
- **Setting `autoUpdater.channel` silently sets `allowDowngrade = true`** (`out/AppUpdater.js:33-45`); set
  it back to `false` afterwards.
- Dev builds report `0.1.0` plus a build number and share the release `appId`, so a dev build pointed at
  the feed would "update" to any release; keep the updater disabled in dev builds.
- **A GitHub feed is a third-party call** from every install on every check (`GitHubProvider.js:40-45,158-185`),
  which conflicts with invariant 4. A `generic` provider on the app host keeps it first-party;
  electron-updater uses its own cookie-less session partition, so a check reveals IP and timing but not
  the account (`electronHttpExecutor.js:6-10`).

---

## 9. Changelog, release notes and "What's new"

### 9.1 Generating release notes

1. `script/raw-changelog.ts` builds a structured commit list from the last release to `HEAD`: drops
   `ignore:|test:|chore:|ci:|release:` commits, cancels revert pairs, maps touched files to sections
   (Core / TUI / Desktop / SDK / Extensions), splits Bugfixes vs Improvements, and credits only
   non-team contributors.
2. `script/changelog.ts:48-60` runs an OpenCode agent with `.opencode/command/changelog.md`, which
   embeds the raw list and instructs the agent to inspect each commit with `git show` rather than trust
   messages, keep one bullet per commit, never invent attribution, write "the least words to get your
   point across — users will skim", and describe second-order user effects.
3. The output becomes the draft release body. Rich `<highlight source="Desktop">` blocks (title, short
   and long description, image or video) are added by hand (inferred).

### 9.2 Serving the public changelog

- `packages/console/app/src/lib/changelog.ts:41-146` fetches the newest 20 GitHub releases (edge-cached),
  parses `##` sections, `-` items and highlight blocks, and never throws.
- `/changelog.json` sends `s-maxage=300, stale-while-revalidate=86400, stale-if-error=86400` on success
  and a 503 with short caching on failure (`routes/changelog.json.ts:9-19`): GitHub is hit at most every
  ~5 minutes per edge, and an outage serves the last good copy for a day.

### 9.3 "What's new" after an update (`packages/app/src/context/highlights.tsx`)

1. Persisted `highlights.v1 = { version }`; on a **fresh install** record the current version silently
   (no What's New on first run); same version: nothing.
2. On an upgrade: if the user disabled release notes, mark seen and **make no request**.
3. Fetch `changelog.json` with an `AbortController` tied to cleanup. On a non-OK response or network
   error, return **without** marking seen, so it retries on the next launch (offline-after-update works).
4. Slice releases from the current version back to (excluding) the previous one, keep only desktop
   highlights, dedupe, **cap at 5** (`:102-138`). Users who skipped several versions see the
   highlights of all of them.
5. Wait 500 ms for the shell to settle, **mark seen first**, then show the dialog, so a crash or reload
   during the dialog never re-shows it (`:195-199`).

The dialog (`components/dialog-release-notes.tsx`): fixed size `min(100vw-40px, 720px)` x
`min(100vh-40px, 400px)`; text on the left, edge-to-edge media on the right (muted looping video or
image); "Next" until the last page, then "Get started"; a ghost "Don't show these in the future" that
flips the setting; thin-bar pager; Escape and arrow keys.

A separate bespoke card ("Introducing Tabs") is driven by **launch classification**: a persisted
`app-version.v1` decides upgrade vs fresh install, which also drives version-gated migrations
(`packages/app/src/context/settings.tsx:85-114,234-338`).

### 9.4 Hush today

No changelog. Release notes are a fixed technical block (version, signing, SHA-256)
(`hush:.github/workflows/release.yml:158-159`). The web app knows neither its own build version nor the
shell version (`hush:apps/web/src/main.tsx`). Because the UI deploys continuously and the shell ships on
merges to `main`, there are two cadences to key "What's new" on.

---

## 10. UI system and polish

### 10.1 Tokens, CSS and theming

- **Cascade layers** `@layer theme, base, components, utilities;` (`packages/ui/src/styles/index.css:1`):
  utilities always beat component CSS regardless of selector order; no `!important` wars.
- **Tailwind as a token vocabulary:** `@theme { --*: initial; }` wipes Tailwind's defaults and maps only
  design tokens; a generated file maps every semantic colour to a utility (`packages/ui/src/styles/tailwind/index.css:9-76`,
  `packages/ui/script/tailwind.ts`). Arbitrary colours simply do not exist.
- **Token tiers (v2):** primitives → semantic roles → **interaction overlays and elevation as tokens**.
  Hover and press are translucent overlays (alpha 4% / 8%), so one token works on any surface; dark-mode
  elevation swaps drop shadows for a hairline plus a top highlight (`packages/ui/src/v2/styles/theme.css:49-136`).
  Mode switching keys off `[data-color-scheme]`, not the media query.
- **Runtime theme = one `<style>` element** (`packages/ui/src/theme/context.tsx:133-160`). No component
  reads the theme; a change is one `textContent` assignment and Solid re-renders nothing. Resolved CSS
  for both modes is cached in `localStorage` for the next cold start and synced across windows through
  the `storage` event.
- **Components are attribute-styled:** `data-component`, `data-slot`, `data-variant` in sibling `.css`
  files (`packages/ui/src/components/button.tsx:14-31`, `button.css`), giving stable selectors for tests
  and state styling from Kobalte's own `data-expanded`/`data-closed`.
- **Small global rules:** `interpolate-size: allow-keywords` (transition to `height:auto` in CSS);
  `[data-popper-positioner] { pointer-events: none }`; `contain: strict` on heavy panels;
  `@container` queries instead of JS resize logic.

### 10.2 Overlays

- **Kobalte wrappers** add only hooks, i18n labels and defaults (`gutter={4}`); exit animations work
  because Kobalte keeps closing content mounted (it depends on `solid-presence`) while CSS keyed on
  `[data-closed]` plays; content scales from Kobalte's computed transform origin.
- **Dialog stack** (`packages/ui/src/context/dialog.tsx`): `useDialog()` captures the caller's owner and
  mounts each dialog with `runWithOwner(owner, () => createRoot(...))`, so the dialog sees the opener's
  contexts but has its own lifetime (it does not die when the menu that opened it unmounts). Only the top
  dialog is modal; `z-index = 50 + layer*10`; close sets `closing`, then disposes after 100 ms to match
  the 100 ms exit animation; one capture-phase Escape handler closes the top dialog only.
- **Popover dismissal** does not steal focus back to the trigger when dismissed by an outside click
  (`popover.tsx:61-116`).
- **Tooltips tuned like native**: 400 ms open, 300 ms skip delay across a toolbar, 0 ms close, no tooltip
  after a click, suppressed while the trigger's own menu is open (`tooltip.tsx:79-153`). Keybind
  tooltips render from the command registry, so rebinding updates every tooltip.
- **Menus** appear in 120 ms and close instantly (`v2/components/menu-v2.css:27`). A menu-dismiss
  controller waits until menu content is disconnected, plus two frames, before opening a dialog from a
  menu item (`packages/app/src/utils/menu-dismiss-controller.ts:1-30`).
- **Toasts coalesce**: an identical toast already on top updates in place and pulses (scale
  1 → 1.025 → 1 over 160 ms) instead of stacking; hidden toasts are `inert`; creating a toast creates no
  ownerless computations (`v2/components/toast-v2.tsx:15-46,187-275`, `test-browser/toast-owner.test.ts`).

### 10.3 Motion

| Element | In | Out |
|---|---|---|
| Tooltip | 120 ms, scale .96 → 1 | 80 ms |
| Menu | 120 ms, scale .96 | instant |
| Popover | 150 ms | 150 ms |
| Dialog | 150 ms, scale .98 | 100 ms |
| Switch thumb | 90 ms | 90 ms |
| Toast move | 280 ms `cubic-bezier(0.2,0,0,1)` | |
| Dock collapse (spring) | 300 ms, bounce 0 | |

Principles: chrome motion 80-160 ms, content and layout motion 250-300 ms; exits faster than entries or
absent; scale from 0.96-0.98, never 0; springs critically damped (`bounce: 0`); no animation for the
initial state (`on(..., { defer: true })`); hand back to `height: auto` after animating so streaming
content is not clipped. `useSpring` takes a `snapKey`: when the session changes it jumps to the target
instead of animating from the previous session's state (`packages/ui/src/components/motion-spring.tsx:14-58`).
Scroll edge fades use CSS scroll-driven animations inside `@supports`, with zero JavaScript
(`packages/app/src/index.css:175-307`). Reduced motion is honoured widely in CSS, but **not** by the JS
springs (a gap hush should not repeat).

### 10.4 Icons, fonts, titlebar, commands

- **Icons**: small UI icons are one hidden inline `<symbol>` sprite injected once; each instance is
  `<svg><use href="#id"/></svg>` with a typed name (`packages/ui/src/components/icon.tsx:109-180`). Large
  sets are external, hashed `sprite.svg` files fetched once (`vite-plugin-icons-spritesheet`). The build
  downloads provider logos from a remote host (`packages/ui/vite.config.ts:36-58`): **do not copy**.
- **Fonts**: commit `f73611696` removed ~4 MB of bundled fonts; v1 uses system stacks, v2 one variable
  Inter file plus one mono file, loaded locally. Measuring code waits for `document.fonts.ready`.
- **Titlebar and drag regions**: containers opt in with an attribute; one global rule exempts `button, a,
  input, textarea, select, [role=button], [role=menuitem], [contenteditable]`; drag regions are disabled
  while a modal is open via `#root:not([aria-hidden])` (`packages/ui/src/styles/base.css:85-98`). Heights
  and the traffic-light inset are counter-scaled for zoom and dropped in fullscreen.
- **Command registry** (`packages/app/src/context/command.tsx`): components `register()` reactive
  command lists that unregister on cleanup; one capture-phase `keydown` listener dispatches through an
  O(1) signature map (`key:mask`); suspended while a dialog is open or a shortcut is being recorded;
  `mod` maps to Cmd or Ctrl; the native menu, palette and tooltips share it.
- **Palette**: renders `resource.latest` so old results stay visible while new ones load; server search
  is aborted and debounced 100 ms per keystroke; rows ignore zero-movement `mousemove` so keyboard
  navigation is not stolen by a static cursor (`components/dialog-command-palette-v2.tsx:126-274`).
  hush's palette already has better combobox semantics (`hush:apps/web/src/CommandPalette.tsx:83-90`).

### 10.5 Perceived-performance patterns

Lazy heavy surfaces (settings, status popover, connect dialog) with race guards
(`components/settings-dialog.tsx:7-25`); skeletons exactly the size of the final content
(`status-popover.tsx:73-76`); `startTransition` for tab switches; a custom overlay scrollbar positioned
by `transform` with a ResizeObserver for growing content (`components/scroll-view.tsx`).

### 10.6 Hush vs OpenCode (UI system)

| Concern | hush | Action |
|---|---|---|
| Tokens | One semantic file (`hush:apps/web/src/tokens.css`) with `data-theme`, `data-accent`, `data-typography` | Keep names; add overlay, elevation, z-index and motion tiers |
| Theme before paint | `initTheme()` runs after the module bundle loads (`hush:apps/web/src/main.tsx:14-16`) | Add a classic preload script in `<head>` |
| Drag regions | Ad hoc per component, only `button`/`a` exempt | Centralize; exempt inputs and roles; disable under modals |
| Dialogs | Native `<dialog>.showModal()` in 13 places | One shared helper now; consider an owner-capturing stack later |
| Tooltips / toasts | `title=` attributes (~28) / none | Add primitives |
| Keyboard | Scattered `keydown` listeners | Port the command registry |
| Icons | ~141 inline `<svg>` elements | Typed symbol sprite |
| Motion | `--motion-fast: 160ms`, `--motion-enter: 500ms` | Add a shorter scale for chrome |
| Fonts | 5 local woff2 families, `font-display: swap`, no preload | Preload first-paint faces; metric-matched fallbacks |

---

## 11. Testing and performance benchmarking

### 11.1 OpenCode's layers

| Layer | Tooling | Where |
|---|---|---|
| Unit (logic and reactive modules) | `bun test --conditions=solid --preload ./happydom.ts` | ~60 `*.test.ts` in `packages/app/src` |
| Browser-condition unit | `bun test --conditions=browser` | `packages/app/test-browser/*` (palette cancellation, toast owner, spring snapping, lineage, ownership, router cleanup, virtualizer invariants) |
| Session race tests | ~75 cases: live-over-fetched, tombstones, delta prefix, optimistic confirmation order, eviction protection | `packages/app/src/context/server-session.test.ts` |
| Ingest tests | Barrier and order preservation, no coalescing of edge-triggered status, bfcache | `packages/app/src/context/server-sdk.test.ts` |
| E2E | Playwright, Chromium, mocked backend via `page.route`; 40 regression specs | `packages/app/e2e/regression/*` |
| SSE transport fixtures | Split chunks, split UTF-8, bursts, heartbeats, clean close, error, **no replay header** | `packages/app/e2e/utils/sse-transport.ts`, `e2e/regression/session-timeline-transport.spec.ts:10-114` |
| Streaming benchmark | Production build, serial, 160 deltas into 320 turns at 30x CPU throttle | `e2e/performance/timeline/session-timeline-benchmark.spec.ts:100-110` |
| Stability oracle | DOM/layout sampled each frame at 4x throttle; invariants checked by a unit-tested analyzer | `e2e/performance/timeline-stability/*`, `e2e/utils/visual-stability/*` |
| i18n parity | Keys, plural forms and placeholders across 60+ locales | `src/i18n/parity.test.ts` |
| Theme preload | Executes the preload script under happy-dom | `src/theme-preload.test.ts` |
| Desktop shell | 13 pure-core `bun:test` files with injected dependencies, no Electron e2e | `packages/desktop/src/**/*.test.ts` |

### 11.2 What the streaming benchmark records

`session-timeline-stream-probe.ts:427-546`, sampled once per animation frame:

- completion time and deltas per second;
- RAF-gap p50/p95/p99/max, gaps over 33 ms and 50 ms, the longest streak over 33 ms, and
  "missed frame budget equivalents";
- long-task count and time;
- layout-shift sum and max, visible row mounts and unmounts, markdown or code subtrees replaced while
  visible, max overlap and gap between adjacent rows, blank samples;
- scroll hygiene: `scrollTo` calls, no-op calls, multiple calls per frame;
- bottom drift and pinned/unpinned transitions;
- identity: did the streaming row or markdown root remount.

The stability oracle declares invariants per scenario: `required`, `continuous-any`, `unique`, `stable`
(same DOM node, no remount), `fixed` (movement under 1 px), `flow` (ordered, no overlap),
`preserve-bottom-anchor`, `acquire-bottom-anchor`, and label stability. Scenarios include parallel shells
completing at staggered times, thinking → reasoning → text handoff, wheel and keyboard during
remeasurement, a row taller than the viewport, task child-link insertion without row replacement, and
reordered or duplicated events.

### 11.3 Policy

- "Before changing session or timeline code, record a production benchmark baseline and compare it after
  the change" (`packages/app/AGENTS.md`).
- "Do not enforce machine-dependent performance thresholds" (`packages/app/e2e/performance/AGENTS.md`):
  CI asserts scenario completion and metric collection; humans compare baselines.
- E2E rules forbid sleeps and frame counting for synchronization (`packages/app/e2e/AGENTS.md`).
- Pure functions are exported next to their contexts so they can be tested directly (`enqueueServerEvent`,
  `coalesceServerEvents`, `pickDirectoriesToEvict`, `seedActiveSessionStatuses`, ...).

### 11.4 Hush's suite and the migration cost

- 843 tests: 593 component tests (41 `.test.tsx`, ~18.2k lines) and 250 pure-logic tests; vitest + jsdom +
  Testing Library (`hush:apps/web/vitest.config.ts`).
- 26 pure `lib/*.test.ts` suites (207 tests) run unchanged under Solid.
- Component tests need: `render(() => <X/>)`; signal-driven props instead of 102 `rerender` calls;
  `fireEvent.input` instead of `change` for text inputs (158 sites); deleting ~296 `act(` wrappers;
  re-expressing two render-count suites as **DOM identity** assertions
  (`hush:apps/web/src/chat-stream-rendering.test.tsx`, `chat-thread.test.tsx`).
- OpenCode has **no** component tests; it tests extracted models and covers UI with Playwright.

---

## 12. Recommendations for hush

The plan keeps hush's strengths (durable per-bot seq log, subscribe-before-replay, idempotent sends,
CAS-claimed schedules, the safe markdown renderer, strict privacy hygiene, the stronger navigation lock)
and adopts OpenCode's mechanisms, not its look. Every item respects `AGENTS.md`: no PII, opaque ids only in
logs, no telemetry or third-party calls in the core product, colours only from `apps/web/src/tokens.css`,
console output only in bootstrap paths. Items are grouped by workstream with an ID for tracking; the
suggested order is in 12.9.

### 12.1 Decisions to make first (they shape everything else)

| ID | Decision | Recommendation |
|---|---|---|
| D1 | Renderer delivery | Keep remote for the rewrite, plus shell first-paint fixes (A1-A3). Prototype https-interception bundling later (section 2.10). |
| D2 | Stream topology | One owner-scoped multiplexed stream carrying every bot and task session, each with its own per-bot seq |
| D3 | Live text | Render streamed text (the OpenCode experience); this changes current tests that assert a compact indicator (`hush:apps/web/src/ChatThread.test.tsx:206`) |
| D4 | Tool payload policy | Durable tool parts stay names, status, call id, timings only (today's `steps` stance, `hush:packages/contracts/src/chat.ts:13-16`); any live arguments or output are ephemeral, never stored or logged |
| D5 | Port strategy | Long-lived migration branch, big-bang switch; Wave 0 (tooling, primitives) merged early |
| D6 | Primitives during the port | Keep native `<dialog>`, the `View` state machine and the exact DOM; adopt Kobalte/owner-stack dialogs, `@solidjs/router` or `MemoryRouter` only after parity, where they add value |
| D7 | Update feed host | First-party `generic` feed on the app host |
| D8 | Install behaviour | Explicit "Restart" (OpenCode) with `autoInstallOnAppQuit` as a product choice |

### 12.2 Server streaming and runtime (S)

- **S1. Split durable and live events; stop persisting deltas.** Add `BotEvents.publishLive(botId, event)`
  in `hush:packages/core/src/events.ts` that fans out without `repo.append` and without a seq. Remove the
  durable `progress` writes and their pruning (`hush:packages/core/src/executor.ts:514-547,569`); keep the
  50 ms coalescer as a **bus** throttle. The model loop must never await a DB write per token. Then remove
  `emitTextProgress: false` (`hush:apps/api/src/app.ts:282-284`). This is the single biggest perceived
  smoothness win.
- **S2. Parts.** Add a `Part` table and repo (ascending time-sortable id, `messageId`, `kind:
  text|reasoning|tool|image|step`, `state`), create the bot message **at run start**, and emit durable
  `message.updated` / `part.updated` carrying the **full** part at boundaries (text end, tool state
  changes, step finish) plus a live `part.delta {messageId, partId, field, delta}`. Mirror OpenCode v2's
  `fragments` buffer (`packages/core/src/session/runner/publish-llm-event.ts:91-119`). Keep `blocks` as a
  projection for old readers. Tool parts follow D4.
- **S3. Crash-safe finalize.** Every exit path (success, error, cancel, crash recovery) writes terminal
  part states and the partial text, in an uninterruptible region, like `processor.ts:553-611` and
  `runner/llm.ts:286-356`. Optionally snapshot long text parts every ~1 s.
- **S4. Fix the cursor-0 replay.** `chat.get` (`hush:packages/core/src/chat.ts:99-100`) returns persisted
  messages and parts **plus live in-memory parts** from a `LiveRuns` registry, with `cursor = latestSeq`
  read first. Deltas are never replayed; the live snapshot covers them.
- **S5. Status channel and follow-ups.** A live `bot.status` (`idle | busy | retry{attempt, nextAt} |
  needs_owner`) plus a snapshot endpoint for reconnect hydration (`packages/opencode/src/session/status.ts:21-52`).
  Accept `chat.send` while busy and queue or steer instead of `CONFLICT`, using a `pendingWake` successor
  run (`packages/core/src/session/run-coordinator.ts:51-65,81-92`); revisit the scheduler's `busy` outcome
  to queue.
- **S6. Retry policy in the adapters.** Disable SDK retries, classify retryable errors, honour
  `retry-after`, exponential backoff with jitter (30 s cap, 5 attempts), publish `retry` with an absolute
  `nextAt` before sleeping (`packages/opencode/src/session/retry.ts:26-207`). Finalize or discard the
  partial part explicitly on a mid-stream retry (OpenCode v1 leaves an orphan text part).
- **S7. One scoped `AbortController` per provider turn** in `hush:packages/adapters/src/*-runtime.ts`,
  tying the fetch, tool signals and child work together; `stop()` awaits settlement instead of racing a
  timeout (`hush:packages/core/src/executor.ts:761-766`).
- **S8. Bounded subscribers.** Replace the unbounded `queue` in `followBotEvents`
  (`hush:packages/core/src/events.ts:61-66`) with a sliding(1) wake plus `listSince(lastSeq)` re-read for
  durable events (`packages/core/src/event.ts:565-604`), and a small bounded queue for live events that
  **ends the stream on overflow**; the client already resubscribes from its cursor.
- **S9. Owner-scoped stream** (D2): `events.subscribe` per user with a per-user listener registry, the
  listener attached eagerly and then a `connected` frame first (OpenCode's `/event` pattern, not its lazy
  `/global/event`, section 4.5), 15 s heartbeat (an SSE comment is cheaper), `Cache-Control: no-cache,
  no-transform`, `X-Accel-Buffering: no`, no compression, and a per-bot resume map `{botId: lastSeq}`.
  It replaces both per-bot `chat.subscribe` and the `chat.previews` polling in `Home.tsx` and `Pet.tsx`.
- **S10. Cheaper event storage.** Stop storing message content in event rows (emit ids; the second copy
  also complicates redaction), add a retention job in `apps/worker` for run-scoped durable events, and
  stop fanning `space.changed` out to every bot of the owner once the owner stream exists. Consider
  moving seq allocation off the `Bot` row that message seqs also lock (`hush:packages/db/src/repos.ts:724-748,818-838`).
- **S11. Normalize the model stream.** A hush `ModelEvent` union with stable block ids (text and
  reasoning start/delta/end, tool input, tool call/result, step finish with usage, provider error with
  `retryable`), with each adapter a pure `(state, chunk) → [state, events]` function
  (`packages/llm/src/route/protocol.ts:36-63`), tested with the scripted runtime
  (`hush:packages/adapters/src/scripted-runtime.ts`).
- **S12. Model history from parts**, including tool call/result pairs with truncated output, and a
  context budget with compaction (`packages/opencode/src/session/compaction.ts:319-557` as reference).
- **S13. Hygiene.** Fix the nonce-heal path that can create a second active run
  (`hush:packages/core/src/chat.ts:194-210`); keep `replicas: 1` documented as a hard constraint until
  fan-out moves to Postgres `LISTEN/NOTIFY` (self-host compatible).

### 12.3 Client ingest and store (C)

These land before or with the Solid port; C1-C2 even work in React.

- **C1. Frame-paced ingest.** Port `enqueueServerEvent`/`coalesceServerEvents` and the leading-edge 16 ms
  flush with double buffers and one `batch()` (`packages/app/src/context/server-sdk.tsx:59-160,218-251`),
  plus the 8 ms macrotask yield in the read loop. Merge only adjacent events with the same `(botId,
  partId, field)`; the merged event carries the last seq. Port the test cases from `server-sdk.test.ts:35-196`.
- **C2. Keep the transport loop.** `hush:apps/web/src/lib/chat-subscription.ts` stays (cursor resume,
  45 s idle watchdog, auth-terminal errors). Add **jitter** to backoff, `pagehide`/`pageshow` stop and
  restart, and a `visibilitychange` check that forces a reconnect when the last frame is older than the
  idle timeout. Do not copy OpenCode's removal of the watchdog or its fixed 250 ms reconnect.
- **C3. Interim Solid store over the existing reducer.** Hold `ChatState` in one signal per open bot and
  expose `createMemo` selectors (`messages`, `run`, `liveRunId`, `liveSteps`, `computer`, `control`,
  `pointer`, `local`). This removes today's "every token re-renders all of `Home`" cost with **zero
  protocol change** (`hush:apps/web/src/lib/chat-store.ts` unchanged).
- **C4. Normalized store** once S2 lands: `{ info[botId], status[botId], message[botId]: Message[],
  part[messageId]: Part[], part_text_accum[partId], permission[botId] }` with binary-search upserts,
  `reconcile` at index and `produce` appends (`packages/app/src/context/server-session.ts:986-1294`).
  Keep compute, pointer and control state in their own slices so pointer moves never invalidate the
  transcript.
- **C5. Snapshot and stream merge via the cursor**: apply the snapshot, then accept only `seq > cursor`;
  if ephemeral deltas overlap a snapshot, use OpenCode's prefix rule (`server-session.ts:632-645`). This
  replaces most of OpenCode's `MessageLoadState` machinery.
- **C6. Optimistic sends.** Reuse `clientNonce` (or a client-minted ascending id, `packages/app/src/utils/id.ts`)
  as the message id; insert the bubble and `queued` status in one batch; the server echo upserts it;
  rollback restores the draft (the restore exists at `hush:apps/web/src/screens/Home.tsx:1316-1322`).
- **C7. Session cache and eviction.** Keep the last ~40 opened chats; never evict the viewed bot, busy
  bots, bots with a pending owner request, or their ancestors; clear every side table on eviction. Bot
  switches become a selector change with no blank state and no refetch; refresh a cached chat older than
  15 s **after** paint (`pages/session/timeline/model.ts:19-41`). Prefetch neighbouring bots on
  `pointerdown`/focus with concurrency 2 and cancellation tokens.
- **C8. Seed status without overwriting** event-written statuses (`server-sync.tsx:168-177`); defer the
  first subscribe until after first paint (rAF + `setTimeout(0)`).
- **C9. Generation tokens** for every async continuation tied to a bot view
  (`pages/session/session-ownership.ts`), and a lineage helper with a cycle guard.

### 12.4 Solid port of `apps/web` (P)

- **P1. Wave 0 (blocking, small).** `vite-plugin-solid`, `jsx: preserve` + `jsxImportSource: solid-js`,
  vitest with `resolve.conditions: ["development", "browser"]` (or Solid's server build runs and effects
  silently do not fire), `@solidjs/testing-library`, Biome's React rules off for `apps/web`. A ~150-line
  primitives module: `createExternalStore`, `createMediaQuery`, `createDocumentVisibility`,
  `createModalDialog` (replacing 13 copies of the `<dialog>` lifecycle), `createOutsidePointer`, `Keyed`,
  `restartAnimation`; a `renderWithProps` test helper. Move shared types and `ComputerGlyph` out of
  component files to break coupling. Delete dead code after sign-off (`DotField`, `SetupCapabilities`,
  `TeamSetup`, `lib/team-names.ts`).
- **P2. Decompose `Home.tsx` in React first**, keeping tests green: `lib/workspace/chat-session.ts`,
  `previews.ts`, `seen.ts`, `navigation.ts`, `WorkspaceSidebar`, `WorkspaceStage`, `ChatTopbar`,
  `workspace-commands.ts`. The chat-session controller becomes the seam for C3/C4.
- **P3. Waves 1-2** in disjoint batches (entrance and onboarding; chat surface; computer; sidebar and
  chrome; Spaces and Skills; Schedule, Team, Settings, Mailbox, Agent resources; pet), then `Home` and
  `App`. Each batch owns its tests.
- **P4. Prove "same UI design".** Translate JSX mechanically with identical tags, classes, `data-*` and
  `aria-*`; leave the 38 CSS files untouched; add a temporary parity script that renders React and Solid
  versions of each leaf with the same fixtures and diffs normalized `innerHTML`.
- **P5. Fix the latent React-isms while porting**: refs read during render, the `SpacesView` render
  helpers, unitless style numbers, non-reactive event-handler props, `onChange` → `onInput` with
  write-back for formatters, explicit `on(...)` for the 25 under-specified effects (section 3.6).
- **P6. Platform adapter.** A `Platform` context (`web | desktop`) with optional `updater`, `version`,
  `whatsNew`, `notify`, `openExternal`, `pet` (`packages/app/src/context/platform.tsx:31-143`), replacing
  `navigator.userAgent.includes("Electron")` (`hush:apps/web/src/main.tsx:17-19`) and direct
  `window.hushPet` reads; keep the `is-desktop` class and `?view=pet` contract.
- **P7. Drafts out of the root.** Per-bot draft stores so a keystroke touches only the composer; keep
  the composer a sibling of the scroller; persist locally only (IndexedDB with a debounced write, never
  logged or synced; consider opt-out).
- **P8. Linting.** Rely on Solid-aware rules where Biome supports them (verify `noDestructuredProps`), or
  review discipline as OpenCode does.

### 12.5 Timeline rendering (T)

- **T1. Rows.** A pure, framework-free `apps/web/src/chat/rows.ts` that projects messages into the row
  kinds hush already renders (`DayDivider`, `UserMessage`, `BotText`, `BotImage`, `Activity`,
  `Thinking`, `Failed`/`Stopped`), keyed by message id and block index or run id, with a per-tag
  `rowEquals` and a `reuseRows(prev, next)` that returns `prev` when nothing changed.
- **T2. Live text.** The live `BotText` row reads only the per-part accumulator; when the durable part
  arrives, render it in the **same row key** so the DOM is reused (test with a "no remount" assertion).
  Add a `createPacedValue` (24 ms steps, 512-char immediate threshold, word snapping).
- **T3. Incremental markdown on hush's safe renderer.** Expose `splitBlocks(text)`; freeze all blocks but
  the last; render with `<Index>` so frozen blocks never update; cache parsed blocks by
  `(rowKey, index, raw)` (LRU ~200); heal the live tail for hush's subset (unbalanced `**`, `*`,
  backticks, open fences; links as text until complete); fast-path appends to an open fence. Add a worker
  only if syntax highlighting is ever added.
- **T4. One scroll-owner module** (`apps/web/src/chat/scroll.ts`): 250 ms gesture gate, self-scroll
  recognition, `scrollTop = scrollHeight` follow, ResizeObserver re-pin, `[data-scrollable]` opt-out,
  `overflow-anchor: none` on `.thread`, rAF-coalesced "Latest" button state, composer-dock re-pin.
- **T5. Activity rows.** Open state in a parent store keyed by message/run id; a `TextShimmer` port for
  running step labels; bounded 240 px `data-scrollable` regions for any tool output; heavy bodies
  (screenshots, file previews) mounted after two frames, LIFO, with cached `min-height` placeholders.
- **T6. Virtualize only when the benchmark shows a need**, and then with every mitigation in section 5.3
  (string-key `<For>`, end anchoring, the offset clamp, measurement snapshots, staged overscan, active-row
  and resize pinning, prepend anchoring). It is the highest-complexity item: all of it or none.

### 12.6 Agents and sub-sessions (G)

- **G1. Agent profiles as data** next to `AgentRuntime` (`hush:packages/core/src/agent.ts`):
  `{ name, description, mode, permission: Rule[], prompt?, model?, steps?, color? }` with a tiny
  last-match-wins engine defaulting to `ask`. Start with the bot's default (primary), a read-only
  `research` subagent and a `general` subagent.
- **G2. A `delegate` (task) tool** in the executor: create a child task session (reuse `createBotSession`,
  marked `origin: "delegated"`), run it through the same drive path, return only its final text wrapped
  with its opaque id, resumable by id. Report the child id in the parent's tool part **before** the child
  starts.
- **G3. Child permission ceiling** exactly like `deriveSubagentSessionPermission`: inherit only the
  parent's denies, deny `delegate` and owner-question/takeover paths by default, persist on the child.
  Depth limit 1. Resolve the runtime **per child**: children of Confidential bots use `privateRuntime`
  only.
- **G4. Transitive, idempotent cancellation** walking a frontier of `parentBotId`/`parentRunId`; a child
  stop fails only the parent's tool call; persist `parentRunId` so an API restart resolves orphaned
  children instead of hanging the parent.
- **G5. UI**: a compact delegated-task card in the parent chat (agent name, description, spinner, open
  icon; tokens only); the child view with a `Parent / Child` breadcrumb, composer replaced by "Back";
  owner requests bubbled by walking the subtree; turn-complete notifications suppressed for children;
  open the root bot's tab when navigating to a child.
- **G6. Shared machine coordination.** Children share the parent's home directory and browser profile
  (`hush:packages/core/src/computer.ts:70-83`); add a per-machine advisory lock for writes or a
  per-session working subdirectory, and document the race.
- **G7. Do not forward parent/child correlation headers** to model providers
  (`packages/opencode/src/session/llm/request.ts:186-203`); they are identifiers sent to a third party.

### 12.7 Desktop shell, updates and What's new (A, U, W)

**Shell foundation**

- **A1. Load resilience.** `did-fail-load`/`did-fail-provisional-load` (main frame, not `-3`) and
  `render-process-gone` handlers for the main window; a bundled `dist/offline.html` styled from the
  copied `tokens.css`; retry with backoff and on `powerMonitor` `resume` or focus. Stop swallowing the
  error at `hush:apps/desktop/src/main.ts:106`.
- **A2. First paint.** A classic `hush-appearance.js` in `<head>` of `apps/web/index.html` that sets
  `data-theme`, `data-accent` and `data-typography` from `localStorage` before CSS; tested under
  happy-dom like `packages/app/src/theme-preload.test.ts`. Optionally `show:false` + `ready-to-show` with
  a short timeout fallback (the remote load makes the fallback essential), and persist the last
  appearance mode so the next cold start opens in the right colour.
- **A3. Permission handlers and CSP.** Default-deny `setPermissionRequestHandler` and
  `setPermissionCheckHandler`, allowing clipboard write (and later microphone for dictation) from the app
  origin only. Add a strict CSP to `serveWebApp` (`hush:apps/api/src/app.ts:212-228`) **before** any
  main-window bridge exists.
- **A4. Minimal app menu** with "About" and "Check for Updates…" (enabled only when the updater is),
  keeping standard edit and view roles.

**Updates**

- **U1. Packaging** (`hush:apps/desktop/electron-builder.yml`): add a universal `zip` target; a
  space-free `mac.artifactName` such as `Hush-${version}-${arch}-mac.${ext}`; replace `publish: null`
  with `{ provider: generic, url: <filled at packaging>, channel: latest }`; keep the DMG out of update
  info (`writeUpdateInfo: false`, `sign: false`). Add `electron-updater` (exact pin) to `dependencies` and
  assert it is inside `app.asar`, or bundle `main.js`.
- **U2. CI.** In `desktop-build.yml`, pass the feed URL only for release builds (dev builds get no feed,
  so their updater stays disabled); extract the zip with `ditto` and re-run `codesign --verify --deep
  --strict`, `stapler validate` and `spctl` on it. In `release.yml`, upload the zip, blockmap and
  `latest-mac.yml` to the draft before `--draft=false --latest`, and publish to the first-party feed store
  with **`latest-mac.yml` written last**. Add an N-1 → N update smoke test.
- **U3. First-party feed** (D7): a `/desktop/updates/*` GET route in the API added to `API_PREFIXES`
  (`hush:apps/api/src/app.ts:186`), no session, no guard, no logging; `no-cache` for `*.yml`, `immutable`
  for versioned zips and blockmaps; files from private storage written by the release job.
- **U4. Controller** (`apps/desktop/src/updater.ts`): port `updater-controller.ts` nearly verbatim (pure,
  injected backend, coalesced checks, sticky ready, errors as data, persisted ready record cleared on
  start) and its tests, with these changes:
  - error **codes** (`offline`, `failed`, `not-in-applications`), never raw messages, because the renderer
    is remote content;
  - stay in `installing` until the process actually exits; return to `ready` only on an updater `error`,
    restart anything `stop()` tore down, and show a friendly error;
  - emit `download-progress` throttled to ~4 Hz so a manual check never looks dead;
  - backoff on errors; skip timer checks while downloading or installing; check at start, every 4-6 h
    with jitter, and on `resume`;
  - `logger = null`; `autoDownload = false`; `allowPrerelease = false`; `allowDowngrade = false` set
    **after** any `channel`;
  - neutralize the staging id: set `autoUpdater.requestHeaders = { "x-user-staging-id": <fixed nil UUID> }`
    (merged over the library's value, `out/AppUpdater.js:333-338`) and verify on the wire;
  - check `app.isInApplicationsFolder()` before downloading and offer `moveToApplicationsFolder()`;
  - `install()` sets `quitting = true` and saves the pet position **before** `quitAndInstall()`, resetting
    on a throw.
- **U5. Bridge** (`apps/desktop/src/main-preload.cts`): `hushDesktop.{ version(), updater.{subscribe,
  check, install}, whatsNew() }` only; OpenCode's attach-before-invoke ordering, one listener with
  fan-out and replay; per-`webContents.id` subscriptions with replace-on-reload. Main validates every
  updater message with an `isMainSender` mirroring `isPetSender` (`hush:apps/desktop/src/main.ts:232-242`)
  and rejects the pet; renderer → main sends **no arguments**; rate-limit `check` (ignore calls within
  ~60 s of the last completed check). Update `window-options.ts` and its tests deliberately: the main
  window gets its own preload, the pet keeps only its own.
- **U6. Update UI** in the Solid app, all feature-detected so browsers and older shells show nothing:
  - a pure `updaterAction(state)` projection with a table test (`packages/app/src/components/updater-action.ts:7-23`);
  - **the primary affordance is a small "Update" pill in `WorkspaceBar`** (no-drag inside the drag
    region), visible only in `ready`/`installing`, one click restarts, spinner and `aria-busy` while
    installing, reduced-motion aware, colours from tokens;
  - **the "popup"**: a one-time, non-blocking toast or popover anchored to the pill the first time
    `ready` appears for a version ("Update ready" — "Restart" / "Later"), with "Later" remembered per
    version (unlike OpenCode, which re-shows after remounts);
  - Settings → Updates: one state-driven button plus a "What's new" switch, with "Up to date" and
    "Couldn't check for updates" toasts mapped from codes;
  - a native dialog fallback when no renderer is subscribed, showing "Downloading…" feedback instead of a
    silent wait.

**What's new**

- **W1. One source of truth**: a curated `apps/desktop/CHANGELOG.md` (or JSON) with a short section per
  version; `release.yml` fails (or accepts an explicit "no notes" marker) when the section is missing, and
  composes the GitHub release body from it plus checksums, replacing the boilerplate.
- **W2. Feed release notes** into `latest-mac.yml` via `releaseInfo` so the update popup can show a
  one-line summary with no extra request (`app-builder-lib updateInfoBuilder.js:16-24`).
- **W3. Bundled What's new**: ship the parsed changelog JSON in the shell's `dist/`; persist
  `lastSeenVersion` with the pet's atomic small-file pattern (`hush:apps/desktop/src/main.ts:140-173`);
  port `highlights.tsx`'s pure logic (silent on first run, mark seen before showing, slice between
  versions, dedupe, cap at 5, setting disables it) with tests. Render as text in a paged dialog styled with
  hush tokens. **Never fetch from a vendor domain.**
- **W4. UI-only changes** ship continuously from `dev`; if they deserve a What's new, key it on a web
  build id (served in the HTML), not the shell version. Optionally show "A newer version of Hush is
  available — Reload" when the running web build id differs from the served one.
- **W5. Notes generation** (optional): OpenCode's raw-commit grouping plus a short, strictly instructed
  model pass (`.opencode/command/changelog.md`) can draft the curated section; a human edits it. No
  private URLs or personal data in generated notes (public repo).

**Channels**

- **A5.** If a dogfood ring is wanted, give it a separate identity (`io.oaksignal.hush.beta`, its own
  product name, profile directory and feed) and prerelease semver, like OpenCode's per-channel apps.
  Today dev and release builds share one bundle id and profile.

### 12.8 UI polish primitives (UI), testing (Q) and privacy guardrails

- **UI1.** Extend `tokens.css` tiers without renaming: overlay hover/pressed via `color-mix`, elevation
  per mode, a z-index scale (dialog 50 + 10 per layer, menu 60, toast 70, tooltip 1000), a motion scale
  (80/120/150 ms for chrome, keep 160 and reserve 500 for decorative entrances). Reset Tailwind spacing,
  radius and text to tokens and reject arbitrary hex classes in CI.
- **UI2.** Centralize drag regions with one attribute and the global exemption list; disable them while
  a dialog is open (`:root:has(dialog[open])` with native dialogs).
- **UI3.** Tooltip, toast (coalescing, `inert` hidden toasts, owner-safe, never echoing message content),
  popover/menu and command-registry primitives with OpenCode's timings and guards; keep
  `ComputerPanel`'s remote keyboard capture outside the registry (suspend or `when()`-scope commands while
  the computer has focus).
- **UI4.** A typed symbol-sprite `Icon` replacing ~141 inline SVGs; vendor any brand assets, never fetch at
  build time.
- **UI5.** `useSpring` with a bot-id `snapKey` that also snaps under `prefers-reduced-motion`; presence for
  custom exits; scroll-driven edge fades; preload the two first-paint fonts with metric-matched fallbacks.
- **Q1.** Pure tests for the coalescer, store reducer, rows projection, scroll owner, eviction, lineage,
  updater controller, `updaterAction`, highlights slicing, bridge sender validation and the theme preload.
- **Q2.** Playwright against a production `vite build` with a mocked oRPC event stream that can split
  frames mid-UTF-8, burst, heartbeat, close cleanly, error and assert resume inputs; drive it with the
  offline scripted runtime.
- **Q3.** A streaming benchmark (RAF-gap percentiles, long tasks, layout shift, row/markdown remounts,
  bottom drift, blank samples) and a small stability oracle (`stable`, `flow`, `preserve-bottom-anchor`,
  `continuous-any`) for: thinking → live text → durable reply, steps completing, an image arriving, the
  composer growing. **Record a baseline on the React app before the port**, compare after each phase, and
  assert no machine-dependent thresholds. Everything stays local: no telemetry.

**Do not adopt** (each conflicts with `AGENTS.md`): Sentry or any remote error reporting; build-time
fetches of remote icons; `console.error` with URLs or payloads (OpenCode `server-sdk.tsx:294-302`,
`markdown.tsx:85`); logging deep-link URLs, renderer console mirroring or net logs; `Access-Control-Allow-Origin: *`
rewriting; `allowDowngrade = true` by accident; unvalidated IPC; Windows `verifyUpdateCodeSignature: false`;
an HTML markdown pipeline that can fetch images; hard-coded hex colours; a dual v1/v2 component set.

### 12.9 Suggested order and impact

| Order | Items | Impact | Effort | Can land before Solid? |
|---|---|---|---|---|
| 1 | Q3 baseline, C1 coalescer, C3 per-field selectors, T4 scroll owner | High (smoothness now) | Low | Yes |
| 2 | S1 live-only deltas + S4 cursor fix + S8 bounded subscribers | Very high (streaming text, scale) | Medium | Yes |
| 3 | P1 Wave 0, P2 `Home` decomposition | Enables the port | Medium | Yes |
| 4 | A1-A3 shell resilience, first paint, CSP | Medium (launch feel, safety) | Low | Yes |
| 5 | P3-P5 Solid waves with DOM parity | High (fine-grained UI) | High | — |
| 6 | S2-S3 parts + C4-C6 normalized store, optimistic sends, T1-T3 live rows and markdown | Very high | High | Partly |
| 7 | U1-U6 updater and popup, W1-W3 What's new | High (requested feature) | Medium | Yes (bridge + React UI also works) |
| 8 | S5, S9 status + owner stream, C7 session cache | High (no polling, instant switches) | Medium | Partly |
| 9 | G1-G7 delegated sub-agents | Medium-high (new capability) | High | — |
| 10 | UI1-UI5 polish, T5-T6, S6-S7, S10-S12 | Medium | Mixed | Mixed |

---

## 13. Open questions

**Product**

1. Should streamed text be shown live (D3)? It changes hush's current "compact indicator until the reply
   lands" contract and its tests.
2. Should tool arguments and output ever be visible live (ephemeral only), or stay labels (D4)? Should
   reasoning be shown, stored, or dropped?
3. Follow-ups while busy: steer the current run at the next step boundary, or queue a new run? Should
   schedules that find the bot busy queue instead of recording `busy`?
4. Delegated children: visible task sessions counted against the 20-per-parent limit, or a hidden kind
   that does not count? Own screen or the parent's? Inline live child progress in the parent chat, or
   navigation only (OpenCode desktop)? Background delegation now, or foreground only first?
5. Should "always allow" approvals granted in a child apply to its parent and siblings (OpenCode's are
   instance-wide)?
6. Update install: explicit "Restart" only, or also install on the next quit? Is "Later" enough, or is
   "Skip this version" needed? Is download progress wanted?
7. Who writes the per-release notes, and should a missing section fail the release? Should UI-only
   changes get their own What's new keyed by a web build id?
8. Should composer drafts (possibly with images) persist across restarts, and should that be opt-in?

**Architecture**

9. Renderer delivery: keep remote (recommended now) or prototype https-interception bundling for local
   first paint? A bundled UI ties every UI change to a signed desktop release.
10. Owner-scoped stream (D2): one stream carrying per-bot seqs with a resume map, or a single owner-level
    sequence? This changes `hush:packages/contracts/src/chat.ts` and `hush:packages/core/src/events.ts`.
11. Hosted scale: will the paid hosted product need more than one API replica soon? If so, the per-bot
    lock, live fan-out and run coordinator need a cross-process design (Postgres `LISTEN/NOTIFY` keeps
    self-hosting intact) before the streaming revamp, not after.
12. Crash durability: is losing up to ~1 s of in-flight streamed text on an API crash acceptable? That
    sets the optional part snapshot cadence.
13. Dialog primitive after parity: keep native `<dialog>` (top layer and inertness for free) or move to an
    owner-capturing Kobalte stack (consistent presence exits, nested context access)? Kobalte is pre-1.0
    (`0.13.11`).
14. Keep vitest + jsdom (recommended) or move to OpenCode's bun test + happy-dom? Must all 593 component
    tests be translated, or may `Home`/`App` orchestration tests move to controller-level unit tests plus
    Playwright?
15. Exact versions: align with OpenCode's pins (`solid-js 1.9.10`, `vite-plugin-solid 2.11.10`) or newer
    releases at least two weeks old? Confirm `@solidjs/testing-library` compatibility with vitest 4.1 and
    jsdom 30. Carry OpenCode's `solid-js` and virtual-core patches if transitions and virtualization are
    used heavily.

**Release and security**

16. Feed host and credentials: is a first-party `generic` feed on the app host acceptable, which storage
    does the release job write to, and which credentials may a `main`-branch job use?
17. Is the Apple signing team permanent? Squirrel ties updates to the Team ID; moving teams strands every
    installed copy on a manual reinstall.
18. Do release builds keep baking the dev-deployed host? If a separate production host is planned, the
    web URL and feed URL must move together.
19. Is a bundler for `apps/desktop` main (esbuild or electron-vite) acceptable, or should packaging rely
    on electron-builder's pnpm module collection?
20. Are Windows and Linux in scope? If so, Windows signing and update-signature verification must be
    decided up front.
21. Background update-check cadence creates a coarse "app running" signal on the first-party host. Is
    4-6 h with jitter acceptable, and is a "check automatically" toggle wanted?
22. Governance: memory notes record a move to a paid, hosted product, but `AGENTS.md` invariants 4 and 5
    are unchanged. This study assumes they still bind; confirm before choosing a GitHub feed or any
    hosted dependency.

---

## Appendix A: corrections and disagreements between sub-studies

| Topic | Disagreement | Resolution |
|---|---|---|
| electron-updater staging id | One sub-study said the per-install UUID "is never sent anywhere"; another said it is sent as a header | **It is sent.** `electron-updater@6.8.9 out/AppUpdater.js:380-391` sets `x-user-staging-id` on every update-info request; `:333-338` merges app `requestHeaders` over it; `:330,518` log it. Override the header and null the logger (U4). |
| Router and Kobalte | The architecture study recommended `@solidjs/router` (`MemoryRouter` on desktop) and Kobalte; the hush inventory recommended neither during the port | Both are right at different times: port with the existing `View` state machine and native `<dialog>` to guarantee identical DOM (D6), then adopt OpenCode-style primitives where they add value |
| Renderer delivery | The shell study leaned toward bundling under the real origin via https interception; the release study recommended staying remote | Stay remote for the rewrite with first-paint and offline fixes (D1); prototype interception later |
| Show on `ready-to-show` | OpenCode shows on `ready-to-show`; the release study noted hush's "show paper now" suits a remote load | Use `show:false` + `ready-to-show` only with a short timeout fallback; the theme preload removes most of the remaining flash |
| Which OpenCode protocol to model | v1 is what ships; v2 is cleaner but lacks status, retry and progress | Hybrid: v2's admission, coordinator, bounded and durable streams; v1's status and retry channel; hush's own seq cursor for resume |
| Resume model | OpenCode's live stream has no cursor and resyncs on reconnect | Keep hush's seq replay; it makes most of OpenCode's snapshot reconciliation unnecessary |

---

## Appendix B: adversarial fact-check log (2026-10-08)

Each load-bearing claim was re-read in source at OpenCode `388406238` (and electron-updater 6.8.9 from a
local install) with the aim of refuting it. "Corrected" rows were edited in place above.

| # | Claim | Verdict | Evidence |
|---|---|---|---|
| 1 | Ingest flushes at most every 16 ms inside one `batch()`, double-buffered, leading edge | Confirmed | `packages/app/src/context/server-sdk.tsx:218-251` |
| 2 | Read loop yields a macrotask every 8 ms; reconnect is a fixed 250 ms | Confirmed | `server-sdk.tsx:219-220,289-291,308` |
| 3 | Coalescing is adjacent-only, keyed by message+part (+field for deltas); v2 `session.*.delta` events coalesce too | Confirmed | `server-sdk.tsx:59-139`; tests `server-sdk.test.ts:44-196` |
| 4 | Text/reasoning deltas are never persisted; part snapshots are durable | Confirmed | `PartDelta` has no `durable` key, `PartUpdated` does (`packages/schema/src/v1/session.ts:502-507,612-642`); `updatePartDelta` only publishes (`packages/opencode/src/session/session.ts:877-885`) |
| 5 | Durable events commit with projectors in one `BEGIN IMMEDIATE` transaction, then broadcast | Confirmed | `packages/core/src/event.ts:205-367` (`behavior: "immediate"`) |
| 6 | v2 per-session `after=seq` stream uses a `sliding(1)` wake: subscribe first, read history, re-read on wake | Confirmed | `packages/core/src/event.ts:563-601`; `packages/core/src/session.ts:346-351` |
| 7 | v2 global stream: 256-entry dropping queue that fails the stream on overflow; 15 s comment heartbeat | Confirmed | `packages/core/src/event.ts:152-164`; `packages/server/src/handlers/event.ts:9,33-37` |
| 8 | Server registers its listener before `server.connected` | **Corrected** | True for v1 `/event` and v2; the v1 `/global/event` route the desktop uses attaches lazily after `connected` (`.../handlers/global.ts:25-47`) |
| 9 | v1 has no seq on the wire | **Corrected** | Durable events are re-emitted as `sync` envelopes with seq (`event-v2-bridge.ts:35-60`); UI and TUI drop them; control plane replays them |
| 10 | Client heartbeat watchdog was removed in `e59ba24b8` | Confirmed | `git show e59ba24b80` deletes `HEARTBEAT_TIMEOUT_MS = 15_000` |
| 11 | Delta reducer appends in place to both the accumulator and `part[field]`; unknown parts dropped | Confirmed | `packages/app/src/context/server-session.ts:1190-1232` |
| 12 | Mid-fetch delta prefix rule keeps unpersisted text | Confirmed | `server-session.ts:632-645` |
| 13 | Busy sessions **and their ancestors** are never evicted | **Corrected** | Content LRU protects the session only (`:513-535`); ancestors are kept only in the info cache (`:260-302`) |
| 14 | `reuseTimelineRows` returns the previous array when nothing structural changed | Confirmed | `pages/session/timeline/row-reconciliation.ts:6-29`, used as a previous-value memo in `projection.ts:44-46` |
| 15 | Projection re-runs on every token because it reads `part.text` | **Corrected (minor)** | Reads text only for reasoning headings and comment parts (`timeline/rows.ts:196,332-333`) |
| 16 | Virtualizer: end anchoring, staged overscan 6→20, active-row pinning, patched offset clamp | Confirmed | `message-timeline.tsx:411-552`; `patches/@tanstack%2Fvirtual-core@3.17.3.patch` |
| 17 | 250 ms scroll-gesture gate; 1.5 s / 2 px self-scroll recognition | Confirmed | `pages/session.tsx:879-892`; `packages/ui/src/hooks/create-auto-scroll.tsx:37-64` |
| 18 | Paced reveal: ≤512-char suffixes immediate, else 24 ms steps snapped to word boundaries | Confirmed | `packages/session-ui/src/components/message-part.tsx:252-347` |
| 19 | Task tool: depth limit `subagent_depth ?? 1`, last text part returned, child failure becomes a tool error | Confirmed | `packages/opencode/src/tool/task.ts:104-118,213-224,341-345` |
| 20 | Cancel cascades transitively through background jobs by `sessionId`/`parentSessionId` | Confirmed | `packages/opencode/src/session/run-state.ts:77-86,111-143` |
| 21 | One serialized runner per session; a prompt while busy joins the running loop | Confirmed | `packages/opencode/src/effect/runner.ts:115-138`; `prompt.ts:1343-1346` |
| 22 | Child permission bubbling is client-side BFS; child completions do not notify | Confirmed | `session-request-tree.ts:3-34`; `context/notification.tsx:338-344` |
| 23 | Updater controller: coalesced checks, sticky `ready`, errors resolve as state, install returns to `ready` | Confirmed | `packages/desktop/src/main/updater-controller.ts:38-95` |
| 24 | `autoDownload=false`, `autoInstallOnAppQuit=false`, `allowDowngrade=true`, 10 min `unref()`'d check cleared on `will-quit` | Confirmed | `packages/desktop/src/main/updater.ts:15-20`; `index.ts:315-318` |
| 25 | Setting `channel` forces `allowDowngrade=true`; staging UUID sent as `x-user-staging-id`, overridable by `requestHeaders` | Confirmed | electron-updater 6.8.9 `out/AppUpdater.js` `set channel`, `computeFinalHeaders`, `getUpdateInfoAndProvider` |
| 26 | Titlebar pill only in `ready`/`installing` and only with the new layout; legacy layout shows a persistent toast | Confirmed | `components/titlebar.tsx:124-135,606-646`; `pages/layout.tsx:2251-2261,2412-2444` |
| 27 | What's new: silent on first run, retry on fetch failure, desktop-only highlights, cap 5, mark seen before showing | Confirmed | `packages/app/src/context/highlights.tsx:102-221` |
| 28 | Release notes come from an LLM changelog command into a draft release; `/changelog.json` parses GitHub releases | Confirmed | `script/version.ts:9-21`, `script/changelog.ts`, `.opencode/command/changelog.md`; `packages/console/app/src/lib/changelog.ts:41-146`, `routes/changelog.json.ts:9-22` |
| 29 | OpenCode has no user-facing schedules | **Corrected** | No in-product scheduler, but the GitHub Action supports `schedule`/`workflow_dispatch` runs (section 7) |
| 30 | Agent loop internals | **Gap filled** | New section 6.1.1 (`prompt.ts:1052-1346`, `processor.ts:640-693`) |
