# Hush SolidJS migration baseline

This document is the baseline for three linked changes:

1. Rewriting the hush web UI (`apps/web`, React 19 today) in SolidJS without changing how it looks.
2. Rebuilding chat streaming and the bot runtime on the approach used by the OpenCode desktop app.
3. Adding app-update notifications, update installation, and a changelog ("What's new") to the desktop
   shell (`apps/desktop`).

It brings together eleven read-only studies, eight of OpenCode and three of hush. It lists what hush
has today, compares each mechanism with OpenCode, ranks the gaps, lists what must not change, and
lists the decisions the owner still has to make.

**Sources and conventions**

- Hush paths are relative to the repository root, at commit `5ea7ccc`.
- OpenCode paths start with `oc:` and are relative to the root of the public OpenCode repository
  (MIT licensed), branch `dev`, commit `388406238`.
- `path:N` and `path:N-M` are line numbers.
- Library internals are cited as `<package>@<version> <path>`. They were read from published package
  sources, not assumed.
- Nothing here changes code. This file is the only artifact.

---

## 0. Summary

1. **The web app ports cleanly because its styling is not tied to React.** All styling is 38 global
   stylesheets (13,955 lines). They key off class names, `data-*`/`aria-*` attributes and five
   `<html>` hooks. If the Solid components emit the same DOM, no CSS changes are needed. That is how
   "keep the same UI design" becomes something a test can check.
2. **The chat reducer is already framework-agnostic.** `apps/web/src/lib/chat-store.ts:183-343` is a
   `(ChatState, BotEvent) => ChatState` function with no React imports (pure apart from
   `new Date()` stamps on runs it has not seen, `:193,:278`), and `lib/chat-subscription.ts:27-84`
   is a framework-agnostic resubscribe loop. The largest smoothness problem is not the reducer.
   Every non-heartbeat event, and every keystroke, re-renders the 2,221-line `screens/Home.tsx`.
3. **Hush's server event log is stronger than OpenCode's in one respect.** Hush has per-bot,
   gap-free `seq` numbers, subscribes before it replays, and resumes exactly from a cursor
   (`packages/core/src/events.ts:53-103`). OpenCode's live stream has no replay. It re-bootstraps
   after a reconnect and needs about 1,400 lines of snapshot-versus-live reconciliation to make up
   for it (`oc:packages/app/src/context/server-session.ts`). **Keep hush's cursor model.** One
   caveat: live fan-out runs after each append commits (`events.ts:23-29`) and the subscriber keeps
   only a high-water mark (`:71,:79`), so a live event delivered out of `seq` order would be dropped,
   not re-read. Ordering rests on commit order on the bot row today; the wake-plus-`listSince`
   design in §6.2 item 3 removes the dependency.
4. **OpenCode is smoother because of five mechanisms, and hush has none of them.**
   - Token deltas never touch the database.
   - Updates are addressed to an id-keyed *part*, not to the whole conversation.
   - The client queues events, coalesces them and applies them in one `batch()` per 16 ms frame.
   - One multiplexed stream carries every session, with a live status channel instead of polling.
   - Fine-grained Solid stores mean a token delta updates one text node.
5. **OpenCode avoids sub-session streaming errors by design, not by special handling.** A child is
   just another session. Every event names its `sessionID`, `messageID` and `partID`. Every write is
   an idempotent upsert into an id-keyed slot. Each session has its own sequence, its own run
   serializer and its own status. Coalescing only merges *adjacent* events with the same key.
   Cancelling a parent walks the job tree. A child's failure reaches the parent as an ordinary tool
   error. Hush's "task sessions" are separate bots, so their streams cannot collide either. But they
   have no runtime link to the parent: no spawn or await, no cancel cascade, and status reaches the
   UI only by polling.
6. **Hush does not stream text, in any environment.** `createApp` hardcodes
   `emitTextProgress: false` (`apps/api/src/app.ts:282-284`), on purpose ("one atomic reply with
   live tool activity"); only the executor unit tests turn it on. The UI never reads `liveText`
   (`apps/web/src/ChatThread.tsx:115-125`). Showing live text is a product decision. The OpenCode
   model makes it cheap enough to turn on.
7. **Desktop updates are blocked in four places.** `publish: null` and a DMG-only target mean no
   `latest-mac.yml` and no zip (`apps/desktop/electron-builder.yml:20-42`). There is no
   `electron-updater`, no main-window preload and no menu. The release pipeline already publishes
   through a draft and flips it public only when complete (`.github/workflows/release.yml:150-166`),
   which is the atomicity an update feed needs.
8. **The privacy invariants rule out several OpenCode habits.** Hush must not copy:
   - Sentry;
   - the vendor-hosted `changelog.json`;
   - logging of URLs and stream errors;
   - `Access-Control-Allow-Origin: *` on every response;
   - unvalidated updater IPC;
   - provider headers carrying session ids;
   - electron-updater's default console logger and its per-install `x-user-staging-id` header.

---

## 1. Hush today: the web app

### 1.1 Headline numbers (`apps/web/src`)

| Bucket | Files | Lines | Notes |
|---|---|---|---|
| Non-test TS/TSX source | 94 | 22,192 | 42 top-level components plus `main.tsx` and `resource-ui.tsx`; 12 screens; 35 `lib/` modules (33 `.ts`, 2 `.tsx`); `ui.ts`, `test-support.ts`, `vite-env.d.ts` |
| CSS | 38 | 13,955 | Global stylesheets: no modules, no nesting, no `@apply` |
| Tests | 69 (41 `.test.tsx`, 28 `.test.ts`) | 22,738 | 593 component tests + 250 pure-logic tests (runner counts; static declarations: 576 `test`/`it` in component files, 278 in `lib/`) |
| Framework-agnostic source | 31 | ~2,800 (2,793) | Ports unchanged (29 `lib/*.ts`, `ui.ts`, `test-support.ts`) |
| Source that needs porting | 62 | ~19,400 (19,398) | All 58 `.tsx`, plus the 4 `lib/*.ts` files that use hooks |
| Ambient types | 1 | 1 | `vite-env.d.ts`, unchanged |
| Dead or test-only | 4 files + 1 export | ~500 (473 in the files, 26 in the export) | `DotField.tsx`, `SetupCapabilities.tsx`, `screens/TeamSetup.tsx`, `lib/team-names.ts`, `ComputerChip` (plus `team-setup.test.tsx`, `lib/team-names.test.ts` and `setup-capabilities.css`) |

React surface to translate:

- About 316 `useState` lines (277 calls) and 244 `useRef` lines (210 calls).
- 138 `useEffect`, 8 `useLayoutEffect` and 4 `useSyncExternalStore`.
- 45 `useId`, 5 `memo` and 2 `createPortal`.
- About 1,100 `className=` lines and about 105 `key=`.

There is no context, router, Suspense or `dangerouslySetInnerHTML`.

Toolchain (`apps/web/package.json`): `react 19.2.3`, `@orpc/client 1.15.0`, `vite 8.3.0`,
`tailwindcss 4.3.3`, `vitest 4.1.11` with jsdom 30 and `@testing-library/react 16.3.0`, and
TypeScript 7.0.2. The Solid swap touches:

- `vite.config.ts:1-21`: replace `react()` with `solid()`. The `/rpc`, `/computers`, `/chat-images`
  and `/healthz` proxy is unchanged.
- `vitest.config.ts:1-11`: add `solid()`. Solid JSX needs the Babel transform, which esbuild cannot
  do. Resolve with the `browser` and `development` conditions, or effects silently never run.
- `tsconfig.json`: set `jsx: preserve` and `jsxImportSource: solid-js`.
- `biome.json`: React's `useExhaustiveDependencies` is suppressed 25 times. Biome has no Solid
  reactivity rules.

OpenCode pins `solid-js 1.9.10` (patched) and `vite-plugin-solid 2.11.10`.

### 1.2 Three structural facts that shape the port

1. **No context, no global store.** All state lives in `App.tsx` (auth and route) and
   `screens/Home.tsx` (everything after sign-in) and is passed down as props. Shared values are
   module singletons (`lib/theme.ts`, `lib/accent.ts`, `lib/typography.ts`, `lib/auth-events.ts`)
   plus `localStorage` and `storage` events.
2. **A pure chat core.** `lib/chat-store.ts` and `lib/chat-subscription.ts` import nothing from React.
3. **A DOM and CSS contract.** The stylesheets read class names, `data-*` and `aria-*` state, and the
   `<html>` hooks `data-theme`, `data-accent`, `data-typography`, `data-view` and `.is-desktop`.

### 1.3 Boot and view model

- **Boot** (`apps/web/src/main.tsx:10-24`):
  1. Read `?view=pet`.
  2. `initTheme`, `initAccent` and `initTypography` write the `<html>` attributes.
  3. If the user agent contains Electron, add `.is-desktop`.
  4. `createRoot(...).render(<StrictMode>…)`.

  Steps 1-3 run **after** the module bundle loads, so dark-theme, accent and typography users can
  see a flash. The fix is the head preload in Recommendations §6.1.
- **`App`** is a hand-written state machine over a `View` union (`App.tsx:28-46`). It uses request
  generations instead of cancellation (`:92`) and ref mirrors to work around stale closures
  (`:82-90`). `Home` stays mounted, hidden and `inert`, under Pricing and AcceptInvite
  (`:359-376`), and is keyed by `me.userId` (`:365`).
- **`Home`** has its own second-level model:
  - `area` (`bots | spaces | mailbox | team | settings`);
  - a per-bot `stageView` (`chat | schedule | skills`);
  - the selected bot, the computer pane, about eight overlay flags, and a deep-link `intent` machine
    (`Home.tsx:162-198`, `:320-330`, `:383`).

  Spaces stays mounted once visited so unsaved edits survive (`:339-343`).
- **Home census:** 45 `useState`, 27 `useRef`, 36 `useEffect`, 4 `useMemo` and 11 `useCallback`
  calls. The 36 effects include three pollers (previews `:693-758`, boot `:917-954`, local host
  `:583-614`) and the single chat-session effect (`:826-894`).

### 1.4 Component dependency layers (a node depends only on lower layers)

| Layer | Components |
|---|---|
| L0 | `ui.ts`, `resource-ui`, `Brand`, `Shield`, `Choice`, `ChatWallpaper`, `CardBotAvatars`, `WorkspaceAssistant`, `WorkspaceRail`, `BotSessions`, `BotViewTabs`, `CommandPalette`, `Dashboard`, `WorkspaceBar`, `BotChatItem`, `ConnectApps`, `ComputerAccount`, `AgentPanel`, `ComputerBoot`, `ComposerAddMenu`, `ComposerVoiceDialog`, `ChatImage`, `ScheduleView`, `SettingsView`, `TeamView`, `WorkspaceMailbox`, `PetMascot`, `lib/markdown`, `lib/skill-icons`, the 4 hook libs |
| L1 | `ThemeToggle`, `PlanPicker`, `ComputerPicker`, `AgentCardsPanel`, `MessageComposer`, `ChatThread`, `SkillsView`, `SpacesView`, `ComputerPanel` |
| L2 | `SetupChrome`, `AgentResources`, `BotStatusViewer`, `Pet` |
| L3 | `AuthEntrance`, `CreateBot` |
| L4 | `Welcome`, `Offline`, `AccessCode`, `Login`, `Resume`, `Reveal`, `AcceptInvite`, `Pricing`, `QuickSetup` |
| L5 | `Home` |
| L6 | `App` |
| L7 | `main` |

Three couplings to break first:

- `BotStatusViewer` imports `ComputerGlyph` from `ComputerPanel.tsx:918-925`.
- `BotViewTabs` imports types from `BotChatItem`.
- `lib/subscription.ts:10` imports types from `Choice.tsx`.

Moving the glyph into `icons.tsx` and the types into `lib/types.ts` makes the batches below
independent.

### 1.5 Migration batches (leaf to root)

**Wave 0: foundation (blocking, about 2-3 days for one engineer)**

- Toolchain: `package.json`, `vite.config.ts`, `vitest.config.ts`, `tsconfig.json`, and Biome
  overrides for `apps/web`.
- `src/lib/solid/` (about 150 lines):
  - `createExternalStore`, `createMediaQuery`, `createDocumentVisibility`, `createEventListener`;
  - `createModalDialog(el, {initialFocus, onRequestClose, restoreFocus})`, which replaces 12 copies
    (in 11 files) of the native `<dialog>` lifecycle;
  - `createOutsidePointer`, `<Keyed by>` and `restartAnimation`.
- `src/test-setup.ts` with a `renderWithProps` helper backed by signals.
- Icon and type extraction (§1.4). This repoints the type import in `lib/subscription.ts:10`.
- Hook libs: `lib/local-device.ts` (delete the hook), `lib/bot-status.ts` and its test,
  `lib/workspace-cards.ts` (return a store and stop destructuring it), `lib/markdown.tsx` and its
  test (keep the parser, rewrite the renderer), `lib/skill-icons.tsx` and its test,
  `resource-ui.tsx`, and the hook half of `lib/computer-stream.ts` (`:362-711`) with its test.
- Carried over unchanged, owned by Wave 0 so that every source file has exactly one owner: the 28
  live framework-agnostic `lib/*.ts` modules (`accent`, `account-format`, `auth-events`,
  `boot-progress`, `bot-identity`, `bot-pins`, `bot-status-story`, `chat-seen`, `chat-store`,
  `chat-subscription`, `composer-text-file`, `computer-input`, `computer-labels`,
  `computer-share`, `deep-link`, `local-speech`, `message-receipt`, `page-templates`,
  `pet-expression`, `pet`, `rpc`, `schedule-format`, `sidebar-width`, `space-tree`,
  `subscription`, `team-invite`, `theme`, `typography`) and their 25 test suites; `ui.ts`,
  `test-support.ts` and `vite-env.d.ts`; and the global stylesheets `styles.css`, `tokens.css`,
  `fonts.css` and `app.css`.
- Remove dead code after owner sign-off: `DotField.tsx`, `SetupCapabilities.tsx` with
  `setup-capabilities.css` and its `@import` (`styles.css:38`), `screens/TeamSetup.tsx` with
  `team-setup.test.tsx`, `lib/team-names.ts` with its test, and the `ComputerChip` export
  (`ComputerPanel.tsx:43-68`, used only by `computer-panel.test.tsx`).

**Wave 1: parallel batches with disjoint file ownership**

| Batch | Source files | Tests owned | CSS (unchanged) | Size |
|---|---|---|---|---|
| A. Entrance and onboarding | `Brand`, `ThemeToggle`, `SetupChrome`, `AuthEntrance`, `Choice`, `PlanPicker`, `ComputerPicker`, `screens/Welcome`, `Offline`, `AccessCode`, `Login`, `Resume`, `Reveal`, `AcceptInvite`, `Pricing`, `QuickSetup`, `CreateBot` | `smoke`, `reveal`, `pricing`, `quick-setup`, `create-bot` | auth, setup-chrome, invite, plans, quick-setup, bot-setup, choice, computer-picker | ~2.0k src + ~1.9k tests |
| B. Chat surface | `ChatThread`, `ChatImage`, `Shield`, `ChatWallpaper`, `MessageComposer`, `ComposerAddMenu`, `ComposerVoiceDialog` | `ChatThread`, `chat-thread`, `chat-stream-rendering`, `ChatImage`, `message-composer`, `composer-add-menu`, `composer-voice-dialog`, `shield` | chat, chat-activity, composer | ~1.8k + ~1.8k |
| C. Computer | `ComputerPanel` (+ `ComputerScreen`, `ComputerResizeHandle`), `ComputerBoot`, `BotStatusViewer` | `computer-panel`, `BotStatusViewer` | computer, bot-status | ~1.3k + ~1.5k |
| D. Sidebar and chrome | `BotChatItem`, `BotSessions`, `BotViewTabs`, `WorkspaceRail`, `WorkspaceAssistant`, `WorkspaceBar`, `CommandPalette`, `Dashboard`, `AgentPanel`, `ConnectApps`, `CardBotAvatars` | `bot-chat-item-menu`, `bot-chat-accessibility`, `command-palette`, `dashboard`, `agent-panel`, `connect-apps` | bot-chat-list, bot-sessions, bot-view-tabs, workspace-assistant, workspace-bar, command-palette, dashboard, agent-panel, connect-apps | ~2.2k + ~1.0k |
| E. Workspace areas I | `SpacesView`, `SkillsView` | `spaces-view`, `skills-view` | spaces, skills | ~2.9k + ~2.0k (riskiest leaf) |
| F. Workspace areas II | `ScheduleView`, `TeamView`, `SettingsView`, `WorkspaceMailbox`, `AgentResources`, `AgentCardsPanel`, `ComputerAccount` | `schedule-view`, `team-view`, `settings-view`, `workspace-mailbox`, `agent-resources`, `computer-account` | schedule, team, settings, workspace-mailbox, agent-resources, workspace-cards, computer-account | ~3.5k + ~2.1k |
| G. Pet window | `Pet`, `PetMascot` | `pet`, `pet-mascot` | pet | ~0.9k + ~1.1k |

**Wave 2: integration (after Wave 1)**

1. Split `screens/Home.tsx` into:
   - `lib/workspace/chat-session.ts`: the chat-session effect (`Home.tsx:826-894`, the 25th
     `useEffect` in source order), `readComputer`, computer seq, and the boot and local-host polls;
   - `lib/workspace/previews.ts`, `lib/workspace/seen.ts`, `lib/workspace/navigation.ts`;
   - `WorkspaceSidebar.tsx`, `WorkspaceStage.tsx`, `ChatTopbar.tsx`, `SidebarResizeHandle.tsx` and
     `workspace-commands.ts`.

   Port it together with the five `home*.test.tsx` files (about 5.4k lines) and `workspace.css`
   (unchanged). Doing this split in React first, with the tests green, turns Wave 2 into 1:1
   translations. The chat-session controller is also the seam where the streaming revamp attaches.
2. Port `App.tsx` and `main.tsx` with `access-flow` and `invite-flow`.

Coverage check: with the Wave 0 lists above, each of the 94 non-test source files in
`apps/web/src` has exactly one owner (Wave 0: 7 ported, 31 carried over, 4 deleted; Wave 1:
49 across batches A-G; Wave 2: 3), and each of the 69 test files and 38 stylesheets is owned once.

The study recommends **coexistence on a long-lived branch with a big-bang switch**, with Wave 0
merged to `dev` early. Solid islands inside React would need two JSX transforms in one build.

### 1.6 Port pitfalls that would visibly break the UI

Grouped by the kind of fix. The catalogue is in the inventory study, §8.

| Pitfall | Sites | Fix |
|---|---|---|
| Destructured props (every component) | e.g. `Home.tsx:152-161`, `ComputerPanel.tsx:168-196`; ~60 default values | `props.x`, `splitProps`, `mergeProps` |
| `onChange` on text inputs | ~22 sites, e.g. `MessageComposer.tsx:236`, `Login.tsx:85`, `SpacesView.tsx:983,1139,1181` | `onInput`; tests switch from `fireEvent.change` to `fireEvent.input` |
| Inputs that transform the typed value | `Login.tsx:85-88` (formatter), `ComposerVoiceDialog.tsx:311-312` (slice) | Write back `e.currentTarget.value` |
| Event handlers chosen conditionally | `ComputerPanel.tsx:756-801`, `WorkspaceBar.tsx:49-62` | Always bind; check the flag inside |
| Render helpers that would recreate DOM | `SpacesView.tsx:798-1321` (would drop textarea focus on every keystroke) | Make them real components that read signals at the leaves |
| Refs read during render | `QuickSetup.tsx:225,250,258,390`, `Home.tsx:1654`, `AgentCardsPanel.tsx:357,362,444,462` | Signals |
| Unitless style numbers | `BotChatItem.tsx:372` (menu `left`/`top`) | `${x}px` |
| camelCase SVG attributes | `ChatWallpaper.tsx:120-122`, `BotChatItem.tsx:432-433`, `skill-icons.tsx:281`, `AuthEntrance.tsx:68` | kebab-case |
| `key`-driven remounts (~22) | `App.tsx:291,334,365`, `Home.tsx:1881,1889,1968,2039`, `ComputerPanel.tsx:375,824`, `ChatThread.tsx:117,487`, `PetMascot.tsx:304,312`, … | `<Show keyed>` or `<Keyed>`; animation restarts via `restartAnimation` |
| Early returns | `Home.tsx:1446`, `AgentPanel.tsx:326,395`, `AgentCardsPanel.tsx:204-235`, all of `App.tsx:271-467` | `<Show>`, `<Switch>`, `<Match>` |
| Effects with deliberate dependency lists | 25 `biome-ignore` sites | `createEffect(on([deps], fn, {defer}))`. Critical case: the chat effect reads `bots` (`Home.tsx:849`) but must re-run only on `[selectedId, chatAttempt]` |
| `onKeyDownCapture`, `onDoubleClick`, `nativeEvent` | `BotChatItem.tsx:134`, `ComputerPanel.tsx:894`, `PetMascot.tsx:153`, `MessageComposer.tsx:228-229` | `oncapture:keydown`, `onDblClick`, `event.isComposing` |
| A component named `Switch` | `ScheduleView.tsx:764` | Rename to `ToggleSwitch` |
| `inert={false}` | `App.tsx:362`, `CreateBot.tsx:187`, `ComputerPanel.tsx:396`, `Home.tsx:1760,2019` | `inert={x \|\| undefined}` |

### 1.7 CSS and token architecture

- **Entry order** (`apps/web/src/styles.css:1-38`): `tailwindcss` → `tokens.css` → `fonts.css` →
  `app.css` → 34 feature stylesheets. The order matters: later files override earlier ones, for
  example `plans.css` restyles notices and `computer-account.css` restyles `.computer-side`.
  `@source "./"` (`:40`) still finds class names in Solid's `class=` attributes, because Tailwind
  scans raw strings.
- **Tailwind is a thin layer.** `@theme inline` (`:50-68`) sets `--color-*: initial` and maps only the
  semantic tokens: paper, surface, canvas, ink, muted, line, line-strong, accent(-soft),
  success/warning/danger(-soft) and inverse. The only utilities used in TSX are `sr-only`,
  `text-danger`, `mt-2 text-sm` and `text-muted hover:text-ink` (`ui.ts:5`).
- **`tokens.css` (322 lines):**
  - Light `:root` (`:3-100`): type scale (caption 12/18 through title 24/32), layout, neutrals,
    accent swatches, status colors, space, radius, shadow, `--motion-fast 160ms`,
    `--motion-enter 500ms` and `--ease-out`.
  - `:root[data-theme="dark"]` (`:102-139`).
  - `:root[data-accent=…]` blocks with dark pairs (`:143-232`). `mono` is the default.
  - Compatibility aliases, including `--font` (default Geist Mono) and `--sidebar: 268px` (`:235-269`).
  - `data-typography` `macos`/`opencode` (`:274-285`).
  - Reduced motion zeroes the durations (`:286-292`).
  - `--site-*` tokens for the public site (`:295-322`).
- **Runtime attribute hooks:**

  | Hook | Set by | Read by |
  |---|---|---|
  | `data-theme` | `lib/theme.ts:38-41` | tokens, `connect-apps.css`, `workspace.css` |
  | `data-accent` | `lib/accent.ts:34-38` | tokens |
  | `data-typography` | `lib/typography.ts:34-38` | tokens |
  | `data-view="pet"` | `main.tsx:12` | `pet.css:7-20` |
  | `.is-desktop` | `main.tsx:17-19` | drag regions and traffic-light insets in `app.css:449-463`, `workspace-bar.css:90-115`, `setup-chrome.css`, `computer.css`, `workspace.css` |
  | Inline custom properties | `--sidebar` (`Home.tsx:1464`), `--computer-share` (`:1754`), `--pet-swing` | `workspace.css`, `computer.css`, `pet.css` |

  None of these depend on React.
- **Desktop coupling.** `apps/desktop/scripts/copy-theme.mjs` copies `tokens.css` into the shell, and
  `window-theme.ts:7-19` reads `--paper` for the window background. The Solid app must keep `--paper`
  under both `:root` and `:root[data-theme="dark"]`, or `window-theme.test.ts:31-40` fails.
- **Animations are pure CSS:** 13 keyframes in `pet.css`, 4 in `chat-activity.css`, 3 in
  `computer.css`, and others. Several restart on a React `key` change, which must be reproduced.

### 1.8 Test inventory and translation

- **Setup.** There is no vitest setup file. Test files manage React themselves (22 set
  `IS_REACT_ACT_ENVIRONMENT`, 37 call `cleanup()`). There is no `user-event` and no jest-dom. RPC is mocked by module
  (`vi.mock("./lib/rpc")`, 15 files). `test-support.ts` provides `ENTITLED_ME`, `HOME_PROPS` and
  `FakeChannel`.
- **Mechanical translation:**

  | API | Count | Solid translation |
  |---|---|---|
  | `render(<X/>)` | ~403 | `render(() => <X/>)` |
  | `getByRole`/`getByText`/`within` | 1,674 / 302 / 332 | unchanged |
  | `fireEvent.click` / `keyDown` | 816 / 131 | unchanged |
  | `fireEvent.change` | 158 | `fireEvent.input` for text inputs; unchanged for select, radio, checkbox |
  | `waitFor` / `findBy*` | ~665 | unchanged |
  | `act(` | ~296 | delete, or use `await Promise.resolve()` |
  | `rerender(` | 102 in 20 files | drive props through signals (`renderWithProps`) |
  | `renderHook` | 1 file | Solid `renderHook` |

- **Largest files:** `home.test.tsx` (4,090 lines, 104 tests), `computer-panel.test.tsx` (1,256 lines,
  25 rerenders), `spaces-view.test.tsx` (1,250), `lib/computer-stream.test.ts` (1,141), `pet.test.tsx`
  (818) and `access-flow.test.tsx` (722).
- **Assertions to rewrite.** `chat-stream-rendering.test.tsx` counts mocked `Markdown` calls, and
  `chat-thread.test.tsx` spies on `scrollHeight`. In Solid, components run once, so the call-count
  assertion would pass trivially. Rewrite them to assert DOM identity: capture `.msg-bubble`, push
  events, and assert it is the same element. The "no scroll measurement on computer-only updates"
  assertion stays meaningful.
- **Unchanged:** 26 pure `lib/*.test.ts` suites (207 tests, 3,282 lines). One of them,
  `lib/team-names.test.ts`, goes with the dead code.
- **For comparison,** OpenCode's app has 117 test files and **no component tests**. It tests extracted
  models with `bun test --preload happydom.ts` and covers the UI with Playwright, including a
  performance suite (`oc:packages/app/package.json:22-30`, `oc:packages/app/e2e/performance/`).

---

## 2. Streaming and bot runtime today, compared with OpenCode

### 2.1 Hush's run lifecycle (production configuration)

```
UI chat.send ─▶ router.ts:542-556 ─▶ core/chat.ts:184-235 (bot lock: nonce idempotency,
               single-active-run check, user msg + queued run + message.created event)
            ─▶ executor.start ─▶ claim under lock (executor.ts:127-164)
            ─▶ context: all messages, text only (:168-214) ─▶ AI SDK streamText (model-runtime.ts:32-124)
            ─▶ loop: text buffered in memory only; tool.called / tool.completed awaited as
               Postgres event transactions (:495-714)
            ─▶ finalize (:558-617): prune transient events, write ONE bot message
               [steps block, text block, image blocks], message.created, run row, run.completed
SSE: chat.subscribe (rpc.ts:197-199) ─▶ followBotEvents (events.ts:53-103) ─▶ oRPC eventIterator
Client: one subscription for the selected bot (Home.tsx:826-894) ─▶ reduceChatEvent ─▶ setLoaded
```

### 2.2 Mechanism by mechanism

| Mechanism | Hush today | OpenCode | Which is better, and why |
|---|---|---|---|
| **Transport** | oRPC `eventIterator` over SSE (`apps/api/src/router.ts:562-577`); 5 s SSE comment keepalive from oRPC | Plain SSE read with `fetch()` and a stream reader. v1 `/global/event` (desktop today), v2 `/api/event` (`oc:packages/app/src/context/server-sdk.tsx:260-317`) | Comparable. OpenCode sends `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`, and never compresses streams (`oc:packages/opencode/src/server/routes/instance/httpapi/handlers/event.ts:63-85`, `.../middleware/compression.ts:6-12`) |
| **Stream scope** | **Per bot, selected bot only**. The stream is torn down on every switch (`Home.tsx:826-894`) | **One stream per server for every session**, including children, routed by `directory` then `sessionID`/`messageID`/`partID` (`oc:…/server-sync.tsx:531-621`) | OpenCode: switching costs no network, and children stream for free |
| **Connection start** | Snapshot first, then subscribe from `snapshot.cursor` | Listener registered before `server.connected` is emitted. Stream opened after first paint (rAF + `setTimeout(0)`, `oc:…/server-sync.tsx:633-648`) | Both avoid gaps on the server side. OpenCode keeps first paint off the stream |
| **Resume** | **Exact**: per-bot `seq` allocated without gaps in the append transaction (`packages/db/src/repos.ts:818-838`; transient rows are deleted at settle, which resume tolerates), subscribe before replay, dedupe by a `seq` high-water mark (`events.ts:53-103`; the reducer repeats it, `chat-store.ts:186`), client resumes from its highest `seq` (`chat-subscription.ts:62`) | **None** on the live stream (no SSE ids, no `Last-Event-ID`). After reconnect: `server.connected`, then re-bootstrap of active directories (`oc:…/server-sync.tsx:546-571`). v2 has `/api/session/:id/event?after=seq`, but the app does not use it | **Hush**. OpenCode's reconciliation machinery exists to make up for this |
| **Snapshot cursor** | `chat.get` returns **cursor 0 while a run is active**, which replays the bot's entire durable history (`packages/core/src/chat.ts:99-100`) | n/a (resync) | Hush bug: O(history) DB, wire and client work, new message identities, stale `liveRunId` flashes |
| **Liveness** | App heartbeat after 15 s of silence (`events.ts:45,97`); client 45 s idle timeout; backoff 250 ms→5 s; session re-validated every 15 s (`chat-subscription.ts:6-8`, `session-watch.ts:15-39`, `app.ts:62`) | Server heartbeat every 10 s (v1) or 15 s (v2, as an SSE comment). **No client watchdog** since commit `e59ba24b8`; fixed 250 ms reconnect with no backoff (`oc:…/server-sdk.tsx:220,307-308`) | **Hush**. Keep the 45 s watchdog and add jitter |
| **Event granularity** | Run level: `run.started`, `progress{delta}`, `tool.called/completed`, `message.created` (full message), terminal `run.*`, computer and space side channels (`packages/contracts/src/chat.ts:220-280`). No part ids, no reasoning | Part level: `message.updated` (full message), `message.part.updated` (**full part**), `message.part.delta{partID, field, delta}`, `session.status`, `session.created{parentID}` (`oc:packages/schema/src/v1/session.ts:502-642`) | **OpenCode**. Self-addressed, idempotent and self-healing: the next full part repairs any lost delta |
| **Assistant message lifecycle** | Built **once at finalize**: one `steps` block, one `text` block, images. The order of text and tools is lost (`executor.ts:558-617`) | Created at run start. Parts created at `text-start`/`reasoning-start`/tool start and finalized at their end (`oc:packages/opencode/src/session/processor.ts:278-551`) | **OpenCode**. A reload mid-run shows partial content, and a crash keeps partial text through `ensuring(cleanup)` (`:553-611`) |
| **Persistence of deltas** | `progress` deltas coalesced to one write per 50 ms, **each a Postgres transaction on the bot row**, awaited in the model loop, pruned at settle (`executor.ts:49,514-547`; `packages/db/src/repos.ts:818-838,854-858`). Turned off in every environment that uses `createApp` (`app.ts:282-284`) | **Never persisted.** In-memory append plus synchronous fan-out. Durable writes only at part boundaries (`processor.ts:500-546`; v2 `fragments` buffer, `oc:packages/core/src/session/runner/publish-llm-event.ts:91-119`) | **OpenCode**. No I/O per token |
| **Durable write path** | Prisma transaction that increments `Bot.nextEventSeq` (a row lock), shared with message seq allocation | SQLite WAL, `BEGIN IMMEDIATE`, projections committed in the same transaction, broadcast after commit (`oc:packages/core/src/event.ts:205-367`) | Both persist before broadcasting. Hush's hot bot row is a scale risk |
| **Server backpressure** | Per-subscriber **unbounded** array (`events.ts:61-66`) | v2: 256-entry dropping queue that **ends the stream on overflow** (`oc:packages/core/src/event.ts:152-164`). Durable stream uses a sliding(1) wake plus a DB re-read (`:565-604`). v1 is unbounded | OpenCode v2 |
| **Client batching** | None. Each SSE event becomes one `setLoaded` on `Home` (`Home.tsx:296-302`) | Queue → replace the tail when it is the same part snapshot → concatenate adjacent deltas with the same key → flush at most every 16 ms with swapped buffers inside one `batch()`. The reader yields every 8 ms (`oc:…/server-sdk.tsx:59-139,218-251,289-291`) | **OpenCode**. At most ~60 store transactions a second whatever the token rate. Coalescing is adjacent-only, so it never reorders events |
| **Client state model** | One immutable `ChatState` per selected bot (`chat-store.ts:50-65`): `liveText`, `liveRunId`, `liveSteps` and computer sub-state in the same object | Normalized `createStore` per server: `info`, `session_status`, `message[sessionID]`, `part[messageID]`, `part_text_accum_delta[partID]`, `permission`, `question` (`oc:…/server-session.ts:196-210`) | **OpenCode**. A child's events cannot touch the parent's arrays |
| **Client apply** | Spread a new state per event. Upserting a known `message.created` re-maps `messages` | Binary search by ascending id, `reconcile` at the index or one `splice`. Deltas are an in-place `produce` append to one field. Unknown parts and deltas are dropped (orphan guard) (`:1094-1232`) | **OpenCode**. Identity preserved, O(log n) |
| **Rendering** | `memo` comparators shield the transcript (`ChatThread.tsx:31-39`). No virtualization. Every message is in the DOM. Live text is never rendered | Pure row projection with identity reuse (`oc:packages/app/src/pages/session/timeline/rows.ts`, `row-reconciliation.ts:6-29`); `@tanstack/solid-virtual` with end anchoring and per-session measurement cache (`message-timeline.tsx:416-551`); only the streaming part's text node updates | OpenCode |
| **Markdown** | Hand-written safe renderer: builds elements, no raw HTML, http(s)/mailto links, images as alt text (`lib/markdown.tsx:4-12`). Parses the whole source | Block split with frozen blocks and a live tail, `remend` healing, worker parse with latest-wins queues, `morphdom` per block, Shiki stream tokens, 24 ms paced reveal (`oc:packages/session-ui/src/components/markdown-stream.ts:53-122`, `message-part.tsx:252-347`) | Use OpenCode's **mechanics** on **hush's renderer**. OpenCode's HTML-plus-DOMPurify path allows remote `<img>`, which conflicts with invariant 4 |
| **Scroll** | Stuck within 48 px, `useLayoutEffect` writes `scrollTop`, ResizeObserver (`ChatThread.tsx:44-79`) | 250 ms user-gesture window; self-scroll recognition (2 px, 1.5 s); `scrollTop` instead of smooth scroll; ResizeObserver re-pins before paint; `overflow-anchor: none`; `[data-scrollable]` opt-out (`oc:packages/ui/src/hooks/create-auto-scroll.tsx`, `session.tsx:879-892`) | OpenCode |
| **Sub-sessions** | Task session = a child `Bot` with `parentBotId`, created only by the owner through `bots.createSession` (`apps/api/src/router.ts:514-520`). Depth is already capped at one (`services.ts:195`), 20 per parent (`contracts/src/domain.ts:10`), cascade-deleted with the parent (`schema.prisma:103`). Separate messages, runs, locks and stream. Shares the parent's machine on its own screen (`packages/core/src/services.ts:186-233`, `computer.ts:70-83`). No runtime link | Child = a session with `parentID`, created by the `task` tool. Own runner, status and sequence. Parent tool part carries `metadata.sessionId` early. Child failure becomes a parent tool error. Abort cascades (`oc:packages/opencode/src/tool/task.ts:92-359`, `session/run-state.ts:111-143`) | Both are collision-free. OpenCode adds orchestration and live visibility |
| **Status tracking** | Derived from the run row and `liveRunId`. Background bots and children through `chat.previews` polling: 20 s, or 3 s while a non-selected bot works (`Home.tsx:271-279`). Each poll runs 2-3 queries per bot and returns full latest messages (`Home.tsx:91-93,693-758`; `core/src/chat.ts:107-122`). The pet polls harder: every 5 s, or 2 s while any bot works, and re-reads `auth.me` on every tick (`Pet.tsx:192-243`, `lib/pet.ts:8-10`) | Live `session.status{idle\|busy\|retry{attempt,message,next}}`, kept in memory, idle deletes the entry. A snapshot seeds reconnects and never overwrites a status an event already set (`oc:packages/opencode/src/session/status.ts:21-52`, `oc:…/server-sync.tsx:168-177`) | OpenCode |
| **Error and retry** | No hush-owned policy. The AI SDK's defaults apply because `maxRetries` is never set: up to 2 silent retries of each model call before streaming starts, exponential from 2 s and honoring retry headers, none after streaming starts (`ai@7.0.127 dist/index.js:2574,2595-2616,9224-9233`). No retry status reaches the UI. Other errors fail the run; the error is sanitized and clamped (`redact.ts:28-34`). AI SDK errors are swallowed and not logged (`model-runtime.ts:50-52`) | Errors are typed data (`MessageAbortedError`, `APIError{isRetryable}`, `ContextOverflowError`, …). Retry policy honors `retry-after`, uses exponential backoff with jitter, makes at most 5 attempts and publishes `retry{next}` before sleeping (`oc:…/session/retry.ts:26-207`). SDK retries disabled (`maxRetries: 0`) | OpenCode, keeping hush's redaction |
| **Cancellation** | `stop()` under the lock: abort, then wait **up to 5 s** for finalize (`executor.ts:734-764`). No cascade to children | `Fiber.interrupt` waits for finalizers. A scoped `AbortController` aborts the provider fetch and tool signals. Cleanup flushes partial text and marks tools interrupted. Cascades transitively to child jobs (`oc:…/effect/runner.ts:171-202`, `session/llm.ts:357-381`) | OpenCode |
| **Busy prompting** | `RunActiveError` → `CONFLICT`; while running, Send and the composer tools are disabled and Stop replaces Send, but typing stays enabled (`core/src/chat.ts:211`, `MessageComposer.tsx:59-70,192,265`) | v1 `ensureRunning` joins the running loop, which picks the message up next iteration. v2 `RunCoordinator` sets `pendingWake` and starts a successor drain, with steer/queue delivery (`oc:packages/core/src/session/run-coordinator.ts:51-92`) | OpenCode |
| **Optimistic send** | None. The bubble appears when `message.created` comes back over SSE (`Home.tsx:1275-1329`) | Client-minted ascending ids; insert plus busy status in one `batch`; three independent confirmation paths; partial rollback (`oc:…/server-session.ts:1322-1378`) | OpenCode. Hush already has `clientNonce` |
| **Model history** | All messages, text blocks only, no budget (`executor.ts:173,188-196`) | Parts history; compaction on overflow; pruning of old tool output (`oc:…/session/compaction.ts`) | OpenCode |
| **Memory bounds (client)** | One bot in memory; everything refetched on each switch | 40-session content LRU that never evicts pinned, busy, permission-pending or loading sessions, or their ancestors (`oc:…/server-session.ts:260-302,513-535`) | OpenCode |
| **Schedules** | 30 s ticker; compare-and-set claim; DST-correct `nextOccurrence`; 1 h missed grace and 10 min busy retry; deterministic nonce (`packages/core/src/schedules.ts:49-124,268-329`) | **No user-facing schedules.** Only CI crons, maintenance loops and the 10-minute updater check | **Hush** |

### 2.3 What hush already does better, and must keep

- Gap-free per-bot `seq`, subscribe-before-replay and exact cursor resume (`events.ts:53-103`).
- Idempotent sends through `clientNonce` and `@@unique([botId, clientNonce])`
  (`packages/db/prisma/schema.prisma:169-187`). Only the pet reuses a nonce when it retries
  (`Pet.tsx:383-386`); `Home` mints a new one per attempt (`Home.tsx:1299`), so its retries are not
  deduplicated today.
- Claim and stop guarded by a lock (`executor.ts:127-164`), and startup reconciliation of stale runs
  (`core/src/chat.ts:242-258`).
- A 45 s client idle watchdog. OpenCode removed its own.
- Schedules claimed by compare-and-set, safe across processes.
- Privacy around tool data. Tool events and `steps` blocks carry names, outcomes and durations, never
  arguments or results (`contracts/src/chat.ts:13-16`). Typed keystrokes are never evented
  (`executor.ts:776-789`). The Confidential runtime never falls back (`executor.ts:171`).

### 2.4 Sub-sessions: why OpenCode's parent and child never corrupt each other's stream

Each mechanism is listed with the failure it prevents. Together they are what hush should adopt.

1. **Every event identifies itself** (`sessionID`, `messageID`, `partID`). There is no implicit
   "current run" on the wire, so a child delta cannot be read as parent text.
2. **Stores are keyed, not one shared transcript.** A child writes `message[childID]` and
   `part[childMsgID]`, never the parent's arrays. No shared live buffer exists to race on.
   (`oc:…/server-session.ts:196-210`)
3. **Sequencing per aggregate and a serializer per session** (`oc:packages/schema/src/v1/session.ts:502-507`,
   `oc:packages/opencode/src/session/run-state.ts:52-69`). Order is total within a session and
   irrelevant across sessions.
4. **Coalescing is adjacent-only and keyed** (`oc:…/server-sdk.tsx:59-139`). Interleaved parent and
   child deltas are never merged, and their order is preserved.
5. **Ephemeral deltas with full-state boundaries.** The next `message.part.updated` replaces the
   accumulated text, so a dropped delta heals itself.
6. **Orphan guard and on-demand resolve.** A part whose message is unknown is dropped outside a
   page load. An event for an unknown session triggers one deduplicated, generation-guarded fetch of
   its info, which brings `parentID` with it (`oc:…/server-session.ts:986-997,1100-1113`).
7. **Status per session.** The parent stays busy while it waits, and the child flips independently.
8. **Eviction respects activity and lineage.** A busy child, a child waiting for permission, and
   their ancestors are never evicted (`:260-302,513-530`).
9. **Generation and ownership tokens** drop late results for views the user has left
   (`oc:packages/app/src/pages/session/session-ownership.ts:3-37`).
10. **No typing into a running child.** The composer becomes "back to parent"
    (`oc:…/composer/session-composer-region.tsx:142-161`), and the server joins a busy session
    instead of starting a second run.
11. **Children answer through one channel.** Only the child's final text becomes the parent's tool
    output, wrapped as `<task id=… state="completed">` (`oc:…/tool/task.ts:64-79,341-345`).
12. **Cancellation is idempotent and transitive in both directions.** Parent abort walks the job
    registry by `parentSessionId`. A child abort fails only the parent's one tool call
    (`run-state.ts:111-143`, `task.ts:321-358`).
13. **Requests bubble on the client only.** The server asks under the child's id. The composer
    walks the session tree down from the viewed session to find pending permissions
    (`oc:…/composer/session-request-tree.ts:3-34`). Notifications ignore children
    (`oc:packages/app/src/context/notification.tsx:343`).

How this maps to hush: per-bot `seq` and per-bot locks already give items 3 and 7 at the server
level. The gaps are on the client (items 2, 4, 6, 8, 9, 13) and in orchestration (items 11-12).

### 2.5 Schedules

Hush is ahead here (`apps/api/src/scheduler.ts`, `packages/core/src/schedules.ts`). The useful
lessons from OpenCode are about structure, not timing:

- Run scheduled turns through the same admission path as user prompts (admit, then wake), so they
  inherit queueing, cancellation and status (`oc:packages/core/src/session/input.ts:41-116`).
- Optionally run a scheduled job as a *delegated child* that reports back to the bot, the way
  OpenCode injects background tasks into the parent (`oc:…/tool/task.ts:227-265`). This keeps the
  main chat clean.
- When the bot is busy, today's skip-or-retry rule could become "queue" once follow-ups exist.

---

## 3. Desktop shell and release pipeline today, compared with OpenCode

### 3.1 Shell

| Concern | Hush (`apps/desktop`) | OpenCode (`oc:packages/desktop`) | Note |
|---|---|---|---|
| Renderer source | **Remote**: the deployed web app, or `127.0.0.1:5175` in dev (`url-policy.ts:6,40-44`; `main.ts:43`) | **Bundled**, served from `oc://renderer` (privileged, secure, standard; path-traversal guard) (`src/main/windows.ts:35-45,291-343`) | Hush's remote origin keeps first-party `__Host-` cookies (`apps/api/src/cookies.ts:13-15,32-36`) and ships UI fixes on every web deploy |
| Backend | Hosted API, same origin, cookie auth | Local sidecar in a `utilityProcess`, basic auth with a password generated per launch | Streaming never crosses IPC in either |
| webPreferences | Hardened. **No preload on the main window** (`window-options.ts:21-25,37-50`, enforced by tests) | Hardened. One preload with about 60 methods | Hush's boundary is tighter |
| Navigation lock | **Stronger**: `web-contents-created` covers every webContents, `will-redirect` and `will-attach-webview` (`main.ts:74-85,313`) | Per window, `will-navigate` only | Keep hush's |
| IPC validation | The pet bridge checks the exact sender, main frame and same origin, and parses every argument (`main.ts:232-242`, `pet.ts:55-163`) | Mostly trusts the renderer. Updater IPC has no sender check (`src/main/ipc.ts:83-96`) | Keep hush's |
| First paint | `backgroundColor` from `--paper` (`window-theme.ts:7-19`), shown immediately, network-bound | `show:false` until `ready-to-show`; theme preload in `<head>`; splash; background pushed from the renderer (`windows.ts:176-231`, `oc:packages/app/public/oc-theme-preload.js`) | Hush follows the OS theme, not the user's choice |
| Load failure | `loadURL(...).catch(() => {})`. Offline launch shows a blank window (`main.ts:106`) | Recovery dialogs for failed load, crashed renderer and unresponsive window, with a guard against stacking (`windows.ts:345-472`) | Gap |
| Permissions | No handlers, so Electron grants by default | Deny by default; allowlist per window and URL (`windows.ts:481-496`) | Gap |
| CSP | None on app HTML (`apps/api/src/app.ts:212-228`) | None | Hush needs one before adding any main-window bridge |
| Menu | Electron default | Built from a shared model; "Check for Updates…" enabled only when the updater is on (`src/main/menu.ts:44`) | Gap |
| Persistence | Pet position: non-blocking read, atomic write (`main.ts:140-173`) | electron-store plus a buffered SQLite draft store (500 ms flush, content-addressed blobs) (`src/main/draft-store.ts:16-82`) | The draft store is the fix for typing lag |
| Channels | Dev and release builds share appId `io.oaksignal.hush` and the profile (`electron-builder.yml:7`, `main.ts:47-51`) | Separate appId, product name and userData per dev/beta/prod channel | Gap, and a hazard for the updater (§3.4) |

### 3.2 Release pipeline

| Step | Hush | OpenCode |
|---|---|---|
| Version | Computed once in `release.yml:57-113`, stamped and verified (`desktop-build.yml:131,137-147`) | `oc:script/version.ts`, written into `package.json` by `prepare.ts` |
| Targets | One **universal DMG**, `writeUpdateInfo:false`, `publish: null` (`electron-builder.yml:20-42`) | Per-arch **dmg + zip**, `latest*.yml` per target, merged per platform (`oc:packages/desktop/scripts/finalize-latest-yml.ts:101-111`) |
| Signing | electron-builder signs, notarizes and staples the `.app`; the workflow then signs, notarizes and staples the DMG and verifies with Gatekeeper (`desktop-build.yml:122-183`) | Notarized `.app`, signed DMG, Azure Trusted Signing on Windows |
| Publish | Draft, then upload DMG and `.sha256`, then `--draft=false --latest` (`release.yml:150-166`) | Draft created with notes, then upload all assets and ymls, then flip public (`oc:script/publish.ts:50-53,68-70`) |
| Release notes | Boilerplate: version, platforms, SHA-256 (`release.yml:158-159`) | Agent-written `UPCOMING_CHANGELOG.md` from a structured commit list (`oc:script/raw-changelog.ts`, `oc:.opencode/command/changelog.md`) |
| Channels | Dev builds are artifacts only (`desktop-mac.yml`) | Separate products per channel; dev never updates (`oc:packages/desktop/src/main/constants.ts:7`) |

### 3.3 The updater and update popup in OpenCode, and what hush needs

**OpenCode's mechanism** (`oc:packages/desktop/src/main/updater-controller.ts:19-95`)

- A pure state machine: `disabled | idle | checking | downloading | ready | up-to-date | installing |
  error` (`oc:packages/app/src/updater.ts:3-11`).
- `check()` is coalesced on one pending promise. It downloads straight after a positive check, so the
  UI only learns about an update once it is `ready`. `ready` is sticky for the session.
- `install()` stops background work, then calls `quitAndInstall()`, and falls back to `ready` if
  that returns without exiting.
- Configuration: `autoDownload:false`, `autoInstallOnAppQuit:false` (install is always explicit),
  `allowDowngrade:true`. Checks run at boot and every 10 minutes on an `unref()`'d timer.
- **Push, not poll.** Main keeps one subscription per `webContents.id`, replaced on reload and
  removed on `destroyed`. The preload attaches its listener *before* invoking subscribe, then fans
  out to many callbacks and replays the last state (`oc:packages/desktop/src/preload/index.ts:5-58`).
- **UI.**
  - A quiet 20 px titlebar pill that widens to "Update" on hover or focus and shows a spinner while
    installing (`oc:packages/app/src/components/titlebar.tsx:619-646`).
  - The legacy layout's persistent toast ("Install and restart" / "Not yet").
  - A pure `updaterAction(state)` projection for the Settings button
    (`oc:…/components/updater-action.ts:7-51`).
  - Native dialogs from the menu.
  - Check and install buttons on the crash page.

**Verified library facts (electron-updater 6.8.9) that change hush's plan**

1. Squirrel.Mac installs only from a **zip**. `MacUpdater` throws if the yml lists none
   (`electron-updater@6.8.9 out/MacUpdater.js:81-85`).
2. Authenticity comes from Squirrel's check that the new bundle meets the running app's code-signing
   designated requirement (Team ID plus bundle id). **Changing the Apple team breaks auto-update for
   every installed copy.**
3. **Correction to the hush release study:** the per-install staging UUID (`<userData>/.updaterId`)
   *is* sent. Every metadata request carries `x-user-staging-id` (`out/AppUpdater.js:386-387`), and
   the library logs it (`:330`, `:518`). `computeFinalHeaders` (`:333-338`) lets
   `autoUpdater.requestHeaders` override the value, so hush must either override the header with a
   constant or pre-seed a constant UUID in `.updaterId`. Verify on the wire before shipping.
4. The default logger is `console` (`:179`); setting `logger = null` installs a no-op. Requests use a
   cookie-less partition (`electronHttpExecutor.js:6-10`).
5. Setting `autoUpdater.channel` silently sets `allowDowngrade = true` (`AppUpdater.js:33-45`).
6. `quitAndInstall` closes windows *before* `before-quit`. Hush's pet vetoes `close` unless
   `quitting` is already true (`apps/desktop/src/main.ts:214-217`), so install must set `quitting`
   first, as OpenCode does (`oc:…/src/main/updater.ts:35-47`).
7. The default zip name contains the space in "Hush bot". GitHub rewrites spaces in asset names,
   and electron-updater's GitHub provider rewrites them to `-`, so the yml URL and the asset would
   never match. Set a space-free `mac.artifactName`.
8. electron-builder notarizes and staples the `.app` before building targets
   (`app-builder-lib@26.17.0 out/macPackager.js:341-347`), and keeps symlinks on macOS
   (`archive.js:56-63`), so the zip carries a valid stapled app. CI should still extract it and run
   `codesign`, `stapler` and `spctl` on the result.

### 3.4 Changelog and "What's new"

| Concern | Hush | OpenCode |
|---|---|---|
| Source | None | GitHub release bodies, with `<highlight source="Desktop">` blocks added by hand (`oc:packages/console/app/src/lib/changelog.ts:41-145`) |
| Delivery | — | `opencode.ai/changelog.json`, edge-cached, CORS `*`, 503 with stale-if-error (`oc:…/routes/changelog.json.ts:1-30`) |
| In-app | — | `HighlightsProvider` (`oc:packages/app/src/context/highlights.tsx:102-221`): persist the last-seen version; stay silent on first run; on a version change fetch, slice releases between the previous and current versions, dedupe, cap at 5, mark seen **before** showing, retry on the next launch after a failure; a setting turns off both the dialog and the request. Paged dialog (`dialog-release-notes.tsx`) |
| Update popup vs What's new | — | Separate. The toast or pill appears *before* install; highlights appear on the first launch *after* it |

For hush, the remote renderer means UI changes ship on web deploy, not on desktop release. A shell
"What's new" should be keyed on `app.getVersion()`. Any UI "What's new" should be keyed on a web
build id. Both must be served first-party or bundled, never fetched from a vendor domain.

---

## 4. Gap list, ranked

Columns:

- **S** is the impact on smoothness and speed; **C** is the impact on correctness, meaning streaming
  errors or state integrity. Each is High, Medium or Low.
- Rows are ordered by combined impact.

### 4.1 Streaming, runtime and client

| # | Gap | S | C | OpenCode mechanism to adopt | Hush files affected |
|---|---|---|---|---|---|
| G1 | Every bot event and every keystroke re-renders the 2,221-line `Home` and the un-memoized sidebar. Drafts live in `Home` | H | L | Normalized Solid store with path writes; per-bot draft store outside the root; composer as a sibling of the scroller with its own state (`oc:…/server-session.ts:196-210`, `oc:packages/app/src/context/prompt-state.ts:240-255`) | `apps/web/src/screens/Home.tsx:268,296-302,1613,1971-1973`; `MessageComposer.tsx` |
| G2 | No client ingest pipeline: one state update per SSE event | H | L | Queue, replace same-part snapshots at the tail, concatenate adjacent deltas, flush at most every 16 ms in one `batch()`, yield every 8 ms (`oc:…/server-sdk.tsx:59-139,218-251,289-291`) | `lib/chat-subscription.ts`, new `lib/stream/ingest.ts` |
| G3 | No parts model. The reply exists only at finalize. Text and tool order is lost. Nothing survives a crash or shows on reload mid-run | M | H | Assistant message created at run start; durable full-part `part.updated` at boundaries; `ensuring` cleanup flushes partial text and marks tools interrupted (`oc:…/session/processor.ts:278-611`) | `packages/contracts/src/chat.ts:7-47,220-280`; `packages/core/src/executor.ts:495-729`, `domain.ts:44-58`; `packages/db/prisma/schema.prisma` (new `Part`) |
| G4 | Opening a busy chat replays the whole durable history (cursor 0) | H | M | Snapshot with `cursor = latestSeq` plus **in-memory live parts** of the active run; prefix rule for refetched text (`oc:…/server-session.ts:632-645`) | `packages/core/src/chat.ts:99-100`; `lib/chat-store.ts:254-259` |
| G5 | Token deltas would be a Postgres transaction each, on the hot bot row, awaited in the loop. That is why they are disabled | H | M | Live-only `part.delta` through the in-process bus; in-memory fragments; one durable write at block end (`oc:…/runner/publish-llm-event.ts:91-119`) | `executor.ts:49,514-547,650-658`; `packages/core/src/events.ts` (`publishLive`); `apps/api/src/app.ts:282-284` |
| G6 | One stream for the selected bot only. Each switch blanks state and refetches everything. Background bots and children are polled (3 s / 20 s) by both the main window and the pet | H | M | One multiplexed stream per account carrying per-bot `seq` (resume map `{botId: seq}`); a 40-bot content LRU with protection; stale-while-revalidate on switch (`oc:…/server-sdk.tsx:260-317`, `oc:…/session-cache.ts:5`, `oc:…/timeline/model.ts:19-41`) | `packages/contracts/src/rpc.ts:197-199`; `apps/api/src/router.ts:562-577`; `core/src/events.ts`; `Home.tsx:91-93,693-758,826-894`; `Pet.tsx:219-243`; `core/src/chat.ts:107-122` |
| G7 | No session status channel (busy, idle, retry, needs owner) | M | M | Live `bot.status`, idle deletes the entry, a snapshot seeds reconnects, the seed never overwrites an event (`oc:packages/opencode/src/session/status.ts:21-52`, `oc:…/server-sync.tsx:168-177`) | `executor.ts` (claim, finalize, ask-owner); contracts; `BotSessions.tsx:7-15`; `BotChatItem.tsx` |
| G8 | Unbounded per-subscriber queue; no "connected" sentinel; no anti-buffering headers | L | M | Bounded queue that ends the stream on overflow; durable stream with a sliding(1) wake plus re-read after `seq`; `server.connected` first; `no-transform` and `X-Accel-Buffering: no` (`oc:packages/core/src/event.ts:152-164,565-604`) | `packages/core/src/events.ts:61-66`; `apps/api/src/router.ts:562-577` |
| G9 | Sub-sessions have no runtime link: no delegate tool, no await, no cancel cascade; parent and child race on the shared machine. (Depth is already limited to one for owner-created sessions, `services.ts:195`; a delegate tool must keep that) | L | M | `task` tool: create a child with a parent id, put the child id early in the parent's tool part, return final text only, child failure becomes a tool error, transitive cancel, depth limit 1, derived permission ceiling (`oc:…/tool/task.ts:92-359`, `oc:…/agent/subagent-permissions.ts:14-27`) | `packages/core/src/services.ts:186-233`, `executor.ts:399-493,734-764`, `computer.ts:70-83`, `agent.ts` |
| G10 | Client has no lineage or tree helpers: pending owner requests in a child are invisible from the parent; children would trigger notifications | L | M | `sessionTreeRequest` BFS; notifications skip children; breadcrumb plus disabled composer in the child; lineage with cycle guard (`oc:…/session-request-tree.ts:3-34`, `oc:…/session-lineage.ts`) | `BotSessions.tsx`, `ChatThread.tsx`, `MessageComposer.tsx`, the Home split |
| G11 | One run per bot, `CONFLICT` when busy, no follow-ups. **R12:** the nonce-heal path recreates a run without the active-run check (`core/src/chat.ts:194-208`). If another run is active, the claim refuses it (`executor.ts:144`) and nothing restarts it, so it stays queued and blocks every later send until Stop or a restart. Reachable through the pet's same-nonce retry | M | M | v2 `RunCoordinator`: `pendingWake` successor drain, steer/queue delivery, admission idempotent by id (`oc:packages/core/src/session/run-coordinator.ts:51-92`, `input.ts:41-116,245-288`) | `packages/core/src/chat.ts:194-211`; `executor.ts:144`; `MessageComposer.tsx:61-70` |
| G12 | Stop waits only up to 5 s and races finalize. No single abort per provider turn. Finalize is not protected against a second stop | L | M | Scoped `AbortController` per turn aborted in `finally`; stop awaits settlement; uninterruptible settlement region (`oc:…/session/llm.ts:357-381`, `oc:…/runner/llm.ts:286-356`) | `executor.ts:734-764`; `packages/adapters/src/model-runtime.ts`, `gateway-runtime.ts`, `near-runtime.ts` |
| G13 | No hush-owned retry policy: only the AI SDK's silent default (2 retries before streaming starts, none after); errors after the stream starts fail the run, and no retry status reaches the UI | L | M | Retryable classification, `retry-after(-ms)`, exponential backoff with jitter capped at 30 s, at most 5 attempts, `retry{next}` status before sleeping, SDK retries off; discard or finalize the partial part explicitly to avoid OpenCode v1's orphan text part (`oc:…/session/retry.ts:26-207`) | adapters; executor |
| G14 | No optimistic user message | M | L | Client-minted id, or echo `clientNonce`; insert plus queued status in one `batch`; confirm by id; restore the draft on failure (`oc:…/server-session.ts:1322-1378`) | `Home.tsx:1275-1329`; `core/src/chat.ts`; contracts |
| G15 | Model history is text-only and unbounded, loaded in full every run, with no compaction | L | H (agent quality; long chats eventually fail) | History built from parts; compaction at a budget; truncated tool output (`oc:…/session/compaction.ts`, `overflow.ts:8-34`) | `executor.ts:173,188-196`; `core/src/agent.ts:38-41`; `model-runtime.ts:126-133` |
| G16 | No virtualization or pagination; whole-source markdown; no streaming markdown | M (H for long chats) | L | Row projection with identity reuse; `solid-virtual` with end anchoring, measurement cache and the clamp patch; block-split markdown with a healed tail and `<Index>` over blocks; paced reveal (`oc:…/timeline/rows.ts`, `row-reconciliation.ts`, `message-timeline.tsx:416-551`, `markdown-stream.ts`, `message-part.tsx:252-347`) | `ChatThread.tsx`; `lib/markdown.tsx`; `packages/db/src/repos.ts:762-768` |
| G17 | Scroll-follow heuristic has no gesture gate and no self-scroll recognition | M | L | `createAutoScroll` plus a 250 ms gesture gate, `overflow-anchor: none`, `[data-scrollable]` boundary chaining, re-pin when the dock resizes (`oc:packages/ui/src/hooks/create-auto-scroll.tsx`, `oc:…/session.tsx:879-892,1944-1965`) | `ChatThread.tsx:44-79`; `chat.css` |
| G18 | The event table grows without bound: message content is duplicated in `message.created` payloads, and `space.changed` and `computer.status` are fanned out per bot | L | M (scale, privacy hygiene) | Live channel for non-replayable signals; events carry ids, not content; a retention job | `repos.ts:854-858`; `core/src/space-tools.ts:196-205`; `computer-boot.ts:100-114`; `apps/worker` |
| G19 | Single-process assumptions (in-process locks, fan-out and active map; `replicas: 1`) | L | L now, H if scaled | Durable read-after-`seq` already works across replicas; wake through Postgres `LISTEN/NOTIFY` (self-hostable) | `core/src/events.ts:6-11`, `locks.ts`; `infra/gcp/k8s/10-api.yaml:32` |

### 4.2 Desktop shell, updates and UI system

| # | Gap | S | C | OpenCode mechanism to adopt | Hush files affected |
|---|---|---|---|---|---|
| D1 | No auto-update: `publish: null`, DMG only, no `electron-updater`, no feed | — | H (fixes cannot reach users) | dmg + zip; generated `latest-mac.yml`; draft-then-publish with the yml written last; a pure updater controller | `apps/desktop/electron-builder.yml`, `package.json`, new `src/updater-controller.ts` + `src/updater.ts`; `.github/workflows/desktop-build.yml`, `release.yml` |
| D2 | No main-window bridge to carry updater state; no CSP; no permission handlers | — | H (security precondition) | Narrow preload with replay and reference counting; **plus** hush's `isPetSender`-style validation; deny-by-default permissions (`oc:…/preload/index.ts:5-58`, `windows.ts:481-496`) | new `apps/desktop/src/main-preload.cts`; `window-options.ts` and its tests; `main.ts`; `apps/api/src/app.ts:212-228` (CSP) |
| D3 | No update affordance in the UI | M | — | Titlebar pill; one-time "Update ready" popup; `updaterAction` projection in Settings (`titlebar.tsx:619-646`, `updater-action.ts:7-51`) | `apps/web/src/WorkspaceBar.tsx` + `workspace-bar.css`; `SettingsView.tsx`; new `lib/desktop.ts` |
| D4 | No changelog or "What's new"; boilerplate release notes | — | L | A curated file feeds the release body, `releaseInfo.releaseNotes` and a bundled `whatsNew()`; port the slicing, dedupe, cap of 5, mark-before-show and setting (`highlights.tsx:102-221`) | new `apps/desktop/CHANGELOG.md` (or JSON); `release.yml:158-159`; web dialog |
| D5 | Dev builds share the appId and profile with release builds and report version `0.1.0`, so a dev build would "update" itself to a release | — | H (once the updater exists) | Feed URL baked only into release builds; separate channel identity if a dogfood ring is wanted (`oc:…/electron-builder.config.ts:32-42`) | `desktop-build.yml:35-38,129-136`; `electron-builder.yml:7` |
| D6 | Offline launch shows a blank window; no crash or hang recovery for the main window | M | M | Local fallback page with retry on resume or focus; recovery dialogs with a guard against stacking (`windows.ts:345-472`) | `apps/desktop/src/main.ts:92-107` |
| D7 | Theme applied after the bundle loads; window shown immediately; OS-driven background | M | L | Head preload script; `show:false` + `ready-to-show` with a timeout fallback for the remote load; validated `setChrome` and a persisted last mode (`oc-theme-preload.js`, `windows.ts:76-82,114-123`) | `apps/web/index.html`, new `public/hush-appearance.js`; `apps/desktop/src/window-options.ts`, `window-theme.ts` |
| D8 | No app menu ("About", "Check for Updates…") | — | L | Menu model with the updater item enabled only when the updater is on, and native dialogs as a fallback (`menu.ts:44`, `updater.ts:63-94`) | `apps/desktop/src/main.ts` |
| D9 | Native `<dialog>` lifecycle copied 12 times; ~28 `title=` tooltips; no toast system; scattered `keydown` listeners; ~141 inline SVGs; drag regions per component | M | L | Dialog stack that captures the owner; tooltip timing rules; coalescing toasts; command registry with one capture listener; typed symbol sprite; one global drag-region exemption list (`oc:packages/ui/src/context/dialog.tsx`, `tooltip.tsx:79-153`, `toast-v2.tsx:187-275`, `command.tsx:357-441`, `icon.tsx:109-180`, `base.css:85-98`) | Wave 0 primitives; `app.css:449-463`, `workspace-bar.css:90-91`, `computer.css:708-712`, `setup-chrome.css:85-90` |

---

## 5. Constraints that must be preserved

### 5.1 Privacy invariants (`AGENTS.md`)

1. **No PII.** Opaque ids only, in events, logs, seen marks (`lib/chat-seen.ts:1-4`), deep links and
   update-feed requests. Neutralize the `x-user-staging-id` header (§3.3).
2. **Credentials stored only as hashes**, and the **account number shown exactly once and never
   logged.** No new `localStorage`, persisted store, URL or route may hold the account number,
   invite tokens or session tokens. Keep hash-only invite and deep-link handling
   (`lib/deep-link.ts:1-41`, `lib/team-invite.ts:1-18`).
3. **Logs carry opaque ids only.** Console output is allowed only in bootstrap paths. Do **not** copy:
   - OpenCode's stream-failure `console.error` with URL (`oc:…/server-sdk.tsx:294-301`);
   - markdown-worker error logging (`markdown.tsx:85`);
   - deep-link URL logging (`oc:packages/desktop/src/main/index.ts:208,220`);
   - electron-log's `spyRendererConsole` and netLog;
   - electron-updater's default logger.

   Never log deltas, part text, tool payloads or event payloads.
4. **No analytics, telemetry or third-party calls in the core product.** This excludes:
   - Sentry (`oc:packages/app/src/app.tsx:409-413`, `oc:packages/desktop/electron.vite.config.ts:17-32`);
   - the vendor-hosted changelog fetch (`highlights.tsx:10`);
   - build-time logo downloads (`oc:packages/ui/vite.config.ts:36-58`);
   - provider headers carrying session ids (`oc:…/session/llm/request.ts:186-203`);
   - a GitHub-hosted update feed polled in the background. Prefer a first-party generic feed.

   Crash dumps stay local (`crashReporter.start({uploadToServer:false})`).
5. **Self-host first, offline-first dev.** `pnpm install && pnpm dev` must keep working with nothing
   else installed. Tests stay deterministic and offline, using the scripted runtime
   (`packages/adapters/src/scripted-runtime.ts`) and the oRPC module mocks. Cross-process fan-out,
   if ever needed, uses Postgres `LISTEN/NOTIFY`, not a hosted pub/sub.

Tool data has specific rules:

- Durable tool parts carry only `{name, callId, status, durationMs, title?}`, as `steps` blocks do
  today (`contracts/src/chat.ts:13-16`).
- Arguments or output, if ever shown live, must be ephemeral and never persisted. They should be
  gated behind a setting.
- `computer.action` carries coordinates and kind only, never typed text (`executor.ts:776-789`).
- A Confidential bot, and any delegated child of one, resolves `privateRuntime` with no fallback
  (`executor.ts:171`, `apps/api/src/runtime.ts:67-87`).
- Stop storing message content in event rows. Today's `message.created` copy means deleting a
  message would also require scrubbing events.

### 5.2 Visual design and copy

- **Colors come only from the semantic tokens in `apps/web/src/tokens.css`.** No product hex in
  components. OpenCode's `text-[#FFF]` (`oc:…/titlebar.tsx:654,667`) is a counter-example. New
  tiers (overlay, elevation, z-index, motion) are added as tokens without renaming existing ones.
  Any literal fallback background in the preload script is generated from `tokens.css` at build time.
- **Keep the DOM contract:** class names, `data-*`, `aria-*`, ids, and the five `<html>` hooks, so
  the 38 stylesheets work unchanged. Prove it with a temporary parity script that renders React and
  Solid versions of each leaf from the same fixtures in jsdom, normalizes `innerHTML`, and diffs.
- **Minimal copy:** "every visible word is UI". Update copy should be "Update ready", "Restart",
  "Later", "Up to date" and "Couldn't check for updates", with the version only in a tooltip. Map
  error codes to short text; never show raw `error.message`.
- `prefers-reduced-motion` already zeroes CSS durations (`tokens.css:286-292`). Any JavaScript spring
  must snap under reduced motion, which OpenCode's do not.

### 5.3 Electron security boundary

- Keep `url-policy.ts` as the only gate: https anywhere, http on loopback only. Keep the
  `web-contents-created` lock, which covers `will-navigate`, `will-redirect`, `will-attach-webview`
  and window-open.
- Any main-window preload stays sandboxed CommonJS. It mirrors channel literals, tested like
  `pet.test.ts:458-490`. It never exposes `ipcRenderer`, passes no free-form strings or URLs from
  renderer to main, and validates the sender like `isPetSender` (`main.ts:232-242`) on every channel,
  rejecting the pet. The pet keeps its own preload only. The shared `HARDENED_WEB_PREFERENCES` stay
  free of any preload.
- Add a strict CSP to the served app before any bridge exists. Rate-limit `check()` so a hostile
  page cannot turn the feed into a beacon.
- Never inject `Access-Control-Allow-Origin: *` (`oc:…/windows.ts:211-221`). Hush authenticates with
  cookies.
- Keep the minimal entitlements (`allow-jit` only) and the stamped-version and Gatekeeper checks in
  CI.

### 5.4 Contracts and engineering rules

- Keep `@hush/contracts` as the single source of truth and the oRPC client and server
  (`eventIterator`). New events are additive variants of `BotEventSchema`. Keep `seq` on durable
  events only, so resume stays exact.
- ESM everywhere, strict TypeScript with `verbatimModuleSyntax`, top-level `import type`, named
  exports only. No speculative abstraction beyond the repository interfaces in `packages/core`.
  Vendor SDKs stay in adapters.
- The desktop shell depends on `tokens.css` `--paper`, the `?view=pet` query, `window.hushPet`, the
  `.is-desktop` class and traffic-light spacing. All must survive the port.
- The repository is public: no secrets, private hostnames, account data or identifiers in docs,
  tests or generated release notes. Feed URLs are baked at packaging time from CI configuration,
  as `hushWebUrl` is (`desktop-build.yml:129,135`).

---

## 6. Recommendations for hush

The work runs as three tracks that can proceed in parallel. They meet at the per-bot chat-session
controller (A3), the event contract (B1) and the desktop bridge (C3).

### 6.1 Track A: Solid port of `apps/web` (UI unchanged)

1. **Before Solid, while still in React:**
   - Fix R12: in `packages/core/src/chat.ts:194-210`, check `findActiveByBot` before recreating a run.
   - Remove dead code once the owner signs off.
   - Extract the icon and type couplings (§1.4).
   - Split `Home.tsx` per §1.5 with the tests green.
   - Add the appearance preload: a classic `public/hush-appearance.js` loaded in `<head>` before the
     module. It reads `hush-theme`, `hush-accent` and `hush-typography` inside try/catch and sets the
     `<html>` attributes. Add a happy-dom test, after `oc:packages/app/src/theme-preload.test.ts`.
2. **Wave 0 foundation** (§1.5). Use small in-repo primitives rather than many
   `@solid-primitives/*` packages. Pin exact versions (OpenCode pins `solid-js 1.9.10` and
   `vite-plugin-solid 2.11.10`, but take the newest versions that are at least two weeks old).
3. **Hold `ChatState` in one signal per open bot, exposed through per-field `createMemo` selectors**
   (`messages`, `run`, `liveRunId`, `liveSteps`, `computer`, `progress`, `control`, `pointer`,
   `local`). This removes G1's "every event re-renders Home" with **no protocol change** and leaves
   `chat-store.ts` and `chat-subscription.ts` untouched. Move drafts into a per-bot store.
4. **Waves 1 and 2** with DOM parity checks. Translate effects with `on(...)` wherever a
   `biome-ignore` exists. Keep native `<dialog>`, the `View` state machine and hash-only deep links
   for the port. Router and Kobalte are open decisions (§7).
5. **Tests:** vitest + jsdom + `@solidjs/testing-library`, with the codemods in §1.8 and
   `renderWithProps`. Re-express the two render-count suites as DOM-identity assertions.

### 6.2 Track B: streaming and the bot runtime (OpenCode mechanics, hush's durable log)

1. **Contract (`packages/contracts/src/chat.ts`), additive:**
   - `message.updated{message}` and `part.updated{part}`: durable, with `seq`, carrying a full
     snapshot of ids and status. Text parts are full text at the boundary. Tool parts are names
     only.
   - `part.delta{botId, messageId, partId, field, delta}`: **live, no `seq`, never stored.**
   - `bot.status{botId, status: idle|busy|retry{attempt, nextAt}|needs_owner}`: live, plus a
     snapshot query.
   - A `connected` sentinel as the first frame.
   - Retire `progress`, and make `message.created` carry ids rather than content.
2. **Server (`packages/core`):**
   - Create the bot message at claim.
   - Keep a `LiveRuns` registry in memory (`runId → {message, parts}`) fed by the runtime.
   - Persist parts at boundaries only. `BotEvents.publishLive` fans out without `repo.append`.
     Reuse today's 50 ms coalescer to throttle bus deltas, not DB writes.
   - Settle every exit path with a durable terminal fact, inside a region a second stop cannot
     interrupt.
   - `chat.get` returns `cursor = latestSeq`, the persisted messages and parts, **and** the live
     parts of the active run. This removes cursor 0 (G4).
3. **Backpressure and hygiene:** replace the unbounded queue in `followBotEvents` with a wake flag
   plus `listSince(lastSeq)`, and give the live channel a bounded queue that ends the stream on
   overflow. Reading durable events back from the store after each wake also means an
   out-of-order fan-out can no longer be skipped by the high-water mark (§0 item 3). Add
   `no-transform` and `X-Accel-Buffering: no`.
4. **One account-wide stream** (`events.subscribe`) with a per-bot `seq` resume map. It replaces the
   per-bot `chat.subscribe` and the preview polls in `Home` and `Pet`. Keep the 45 s idle watchdog,
   add jitter to backoff, and stop and resume on `pagehide`/`pageshow`.
5. **Client store** (replacing `ChatState` behind the A3 selectors):
   - Shape: `{info[botId], status[botId], messages[botId], parts[messageId], liveText[partId]}`.
   - Writes: binary search plus `reconcile`, and an in-place `produce` append for deltas.
   - The ingest pipeline from G2, as exported pure functions with OpenCode's barrier and order tests
     (`oc:…/server-sdk.test.ts:88-196`).
   - Accept only `seq > cursor` for durable events.
   - Keep accumulated text when a refetch returns a prefix of it (prefix rule).
   - A 40-bot LRU that never evicts the viewed bot, busy bots, bots with pending owner requests, or
     their ancestors. Clear every side table on eviction.
   - Generation tokens on every async resolve.
6. **Runtime:**
   - One scoped `AbortController` per provider turn, with `stop()` awaiting settlement.
   - A typed retry policy in the adapters, with `maxRetries: 0` on `streamText` so the SDK's
     silent retries do not stack with it.
   - Map AI SDK `reasoning-*` parts (dropped today at `model-runtime.ts:114-115`) if the owner wants
     reasoning.
   - History built from parts, with a context budget and compaction.
   - Normalize each adapter as a pure `(state, chunk) → [state, events]` function
     (`oc:packages/llm/src/route/protocol.ts:36-63`).
7. **Follow-ups:** accept `chat.send` while busy using a `pendingWake` successor run (queue) and,
   optionally, steering at step boundaries. The composer's `!running` gate and the schedule `busy`
   outcome change with it.
8. **Sub-agents:**
   - A `delegate` tool that reuses `createBotSession` rows marked as delegated. Report the child id
     early in the parent's tool part. Return final text only, redacted (`core/src/redact.ts`).
   - Keep the existing depth limit of 1 (`services.ts:195`). Child permissions inherit only the
     parent's denies. Cancel transitively by
     `parentBotId`. A child failure becomes a parent tool error. Resolve the runtime per child.
   - Coordinate the shared machine: a per-machine advisory lock for writes, or a working
     subdirectory per session.
   - Client: a compact task card in the parent; breadcrumb and disabled composer in the child; BFS
     bubbling of owner requests; no notifications from children.

### 6.3 Track C: desktop updates and changelog

1. **Packaging:**
   - Add a universal `zip` target and a space-free `mac.artifactName`.
   - Replace `publish: null` with `{provider: generic, url: <baked at packaging>, channel: latest}`,
     still building with `--publish never`.
   - Keep the DMG out of update info.
   - Add `electron-updater` to `dependencies` with an exact pin, and assert it is inside `app.asar`
     in CI (or bundle `main.js`).
   - Bake the feed URL **only** into release builds (D5).
2. **CI:** extract the zip and verify it with `codesign`, `stapler` and `spctl`. Upload the zip,
   blockmap and yml into the draft. Publish to the first-party feed store with the yml **last**.
   Watch the 500 MB artifact budget (`desktop-build.yml:189`); build the zip only for releases.
3. **Main process:**
   - Port `updater-controller.ts` and its tests nearly verbatim, as a pure module with an injected
     backend and errors as data. Use **error codes**, not raw messages.
   - Configure `logger = null`, `autoDownload = false`, `allowPrerelease = false`, and
     `allowDowngrade = false` set **after** any `channel`.
   - Override or pin the staging id.
   - Check at start, every 4-6 hours with jitter, and on `powerMonitor` `resume`, using an
     `unref()`'d timer.
   - Before downloading, check `app.isInApplicationsFolder()`.
   - `install()` sets `quitting = true` and saves the pet position before `quitAndInstall()`. It
     stays `installing` until `before-quit-for-update` or an `error` arrives, which avoids
     OpenCode's half-stopped state.
   - Report `download-progress`, throttled.
   - Add a minimal menu: About and "Check for Updates…".
4. **Bridge:** `main-preload.cts` exposes `hushDesktop.{version(), updater.{subscribe, check,
   install}, whatsNew()}` with OpenCode's "listener before invoke" ordering, last-state replay and
   subscriptions keyed by webContents, and hush's sender validation. The web app detects it by
   feature (`window.hushDesktop`), which also replaces user-agent sniffing.
5. **UI (Solid):**
   - A "Restart to update" pill in `WorkspaceBar`, set to `no-drag`, visible only in `ready` and
     `installing`.
   - A one-time "Update ready" popover anchored to the pill (Restart / Later), remembered per
     version.
   - A Settings → Updates row driven by `updaterAction`.
   - Check and install offered on the offline and fatal screens.
6. **Changelog:**
   - One curated `apps/desktop/CHANGELOG.md` (or JSON). `release.yml` fails or warns when the
     section for the version is missing, composes the GitHub notes from it, and passes it to
     `releaseInfo.releaseNotes`.
   - The parsed JSON is bundled into `dist/`.
   - `whatsNew()` returns `{from, to, items}` once per version, using the atomic small-file pattern
     (`main.ts:140-173`).
   - Plain-text rendering, a cap of 5, mark before showing, and a settings toggle.
7. **Shell resilience:** a local `offline.html` styled from the copied tokens, with retry on resume
   or focus; `show:false` + `ready-to-show` with a timeout; deny-by-default permissions; CSP on
   `serveWebApp`.

### 6.4 Measurement (all tracks)

- Before changing the chat surface, record a baseline with a Playwright production-build probe
  driven by the scripted runtime.
- The probe streams N deltas into a bot with a long history under CPU throttle. It reports
  requestAnimationFrame-gap percentiles, long tasks, layout shift, `rowReplaced` /
  `markdownReplaced`, row overlap or gap, blank samples and bottom drift
  (`oc:packages/app/e2e/performance/**`).
- Add a stability oracle with the `stable`, `flow`, `preserve-bottom-anchor` and `continuous-any`
  invariants for: thinking → live text → durable reply, steps completing, an image arriving, and
  the composer growing.
- Follow OpenCode's policy: **no machine-dependent thresholds**, compare against the baseline, and
  keep everything local with no telemetry.

### 6.5 Suggested order

1. A1, A2, C7 (shell resilience) and B3 (bounded subscribers). Low risk and independent.
2. A3 and Wave 1, in parallel with C1-C4 (updater core, no UI yet).
3. B1, B2 and B5 behind the A3 selectors, with live-text display behind a flag until the owner
   decides. Then Wave 2.
4. C5, C6, then B4 (account stream) and B7 (follow-ups).
5. B6, then B8 (sub-agents). Virtualization (G16) only once the probe shows a need, and only with
   all of OpenCode's mitigations.

---

## 7. Open decisions for the owner

Each item has a suggested default ("lean") and the trade-off it carries.

1. **Bundled or remote renderer.** Lean: **remote**, plus a local offline fallback, a theme preload
   and `show:false`.
   - Remote keeps first-party `SameSite=Lax` cookies, the request guard, `CORP: same-origin` and
     continuous UI deploys.
   - Bundling the OpenCode way (`oc://`) makes every API call cross-site. It would need either a
     main-process proxy for `/rpc`, `/computers` and `/chat-images` that streams, or interception of
     `https` for the exact app host and static paths (prototype first).
   - This decision also sets what "What's new" is keyed on, and whether UI fixes need a signed
     release.
2. **Update feed host and privacy.** Lean: **generic provider on the app host**, served by an
   unlogged `/desktop/updates/*` route with no cookies, guard or session, and immutable caching for
   versioned zips. A GitHub feed is zero-infrastructure but makes background third-party calls from
   every install. Also decide how to neutralize `x-user-staging-id`: pre-seed a constant `.updaterId`
   or override the header. Verify on the wire.
3. **Install behavior.** Explicit "Restart" only, as OpenCode does (`autoInstallOnAppQuit:false`), or
   silent install on next quit? Is "Skip this version" needed? Should downloads happen automatically
   on metered connections? What check cadence is acceptable, given each check is a coarse activity
   signal to the first-party host?
4. **Rollback.** Re-mark an older release as latest (`allowDowngrade:true`, OpenCode), or always roll
   forward with a patch (lean)?
5. **Channels.** Should dev builds update? If yes, they need a separate identity (appId, product
   name, profile directory) and prerelease semver. Is the current Apple signing team final? A later
   change strands every installed copy.
6. **Data-model scope.** A new `Part` table with `Message.blocks` kept as a projection (lean), or
   extend `blocks` in place? Should reasoning be persisted, shown collapsed, or kept ephemeral (it is
   model output, like text)? Should tool arguments or output ever be shown live (ephemeral only,
   behind a setting) or stay labels only (lean)? How much in-flight text may be lost on an API crash
   (this sets the snapshot cadence, for example about 1 s)? Which durable events must stay
   replayable after a run settles?
7. **Live text.** Today's product contract is "one atomic reply with live tool activity"
   (`app.ts:282-284`, asserted in `ChatThread.test.tsx:206`). Streamed text (with paced reveal and
   incremental markdown) is the OpenCode experience. Decide before B5 and the chat UI port. Code
   highlighting (Shiki in a worker) is a separate size trade-off.
8. **Follow-ups and schedules.** Should a message sent mid-run steer at the next step boundary,
   queue a new run, or both? Should a schedule that fires while the bot is busy queue or skip, as now?
9. **Stream topology.** One account-wide stream with per-bot `seq` (lean), or stay per bot with
   connections held in a registry above the routes? This decides whether the chat-session controller
   is per bot or per workspace.
10. **Sub-agent scope.** Delegated children as rows in the bot table, visible in the sidebar, counted
    against the limit of 20 (`contracts/src/domain.ts:10`), or a hidden lighter kind? Should they get
    their own screen on the shared machine, or share the parent's? Should "always allow" decisions
    granted in a child apply to the whole lineage? Inline live child progress in the parent, or
    navigation only (OpenCode desktop)? Foreground-only delegation first (OpenCode's default)?
11. **UI primitives.** Native `<dialog>` (top layer and inertness for free; needs `@starting-style`
    for exits and `:has(dialog[open])` to disable drag regions), or Kobalte plus a provider stack
    (owner-safe, presence exits; pre-1.0 at 0.13.11)?
12. **Router.** Keep the `View` state machine for the port (lean: no URL state, privacy-scoped
    hashes, DOM parity), or adopt `@solidjs/router` with a desktop `MemoryRouter` later?
13. **Test ambition.** Translate all 593 component tests for parity, or move `Home` and `App`
    orchestration tests to controller-level unit tests plus Playwright, as OpenCode does?
14. **Coexistence.** Big-bang switch on a long-lived branch (lean), Solid islands inside React, or a
    sibling `apps/app` package?
15. **Hosted scale.** Will the API need more than one replica soon? If so, design cross-process
    wake (`LISTEN/NOTIFY`) and distributed run locks now, because live fan-out and the active-run
    map are in process today.
16. **Changelog ownership.** Who writes the user-facing lines each release? Should a missing section
    fail the release? Should UI-only changes get their own "What's new", keyed by a web build id?
17. **Draft persistence.** Should composer drafts survive an app restart (local IndexedDB with a
    debounce, never synced)? Should that be opt-in, since bot conversations may be sensitive?
18. **`window.hushHost`.** `lib/local-device.ts:8,40` reads it, but nothing sets it. Should the new
    main-window preload provide the hostname, or should the field go?
19. **Windows and Linux.** Out of scope for now? If they ship, decide NSIS publisher verification up
    front, and do not copy OpenCode's `verifyUpdateCodeSignature:false`.

---

## 8. Fact-check log

The hush claims above were re-checked against the code at `5ea7ccc` on 2026-10-08. The
streaming lifecycle, cursor and resume, delta persistence, task sessions, schedules, desktop
shell and release facts held. These were corrected in place:

- Inventory (§1.1): the porting set is 62 files and about 19,400 lines, not 63 and 18,300; the
  framework-agnostic set is about 2,800 lines, not 3,900; `vite-env.d.ts` is listed. React counts
  are 138 `useEffect` and 8 `useLayoutEffect`. The `Home` census is 45 `useState`, 27 `useRef`,
  4 `useMemo` and 11 `useCallback` calls, and 36 effects.
- Batches (§1.5): 31 unchanged source files, `lib/skill-icons.test.tsx`, four global stylesheets
  and `workspace.css` had no owner. The dead-code list now names its tests and CSS. Each source,
  test and CSS file now has exactly one owner. The `<dialog>` lifecycle is copied 12 times, not 13.
  Batch A is ~2.0k source lines and D ~2.2k; "effect #20" now names the chat-session effect.
- Streaming (§0, §2.2): `emitTextProgress: false` applies in every environment, not only
  production. The AI SDK's default retries do apply (G13). The previews poll speeds up only for
  non-selected bots, and the pet polls at 5 s or 2 s. Typing stays enabled while a run is active.
  A caveat on out-of-order live delivery was added to the cursor model.
- Sub-sessions (G9): depth is already capped at one. R12 (G11) is reachable through the pet's
  same-nonce retry; `Home` never reuses a nonce.
- Citations: `lib/local-device.ts:8,40` and `vite.config.ts:1-21`.

The test totals (593 component and 250 pure-logic tests) are runner counts that were not re-run.
The OpenCode citations were not re-checked here.
