# Hush desktop design

The desktop uses Onsell Clarity v2 as its typography, spacing and component foundation.
Hush refines that foundation with ivory and graphite surfaces and a selectable accent,
with restrained violet as the default. Monochrome offers a neutral black/charcoal or
white/gray foundation instead.
`apps/web/src/tokens.css` is the authoritative source for the live product; Hush compatibility
aliases resolve to its semantic values. The older material in `design/` remains a record of
the original HUSH system; it does not override the desktop direction here.

## Principles

Ivory paper, graphite surfaces, readable type and restraint. Primary controls use the chosen
accent; fine borders and quiet emphasis fills establish focus and selection. Success uses muted
blue, warning uses amber and danger uses rose; colors describe actual states. Product
surfaces, profiles and statuses use no green or dark green. Light and dark share token
names via `[data-theme]`. Violet, Blue, Bronze, Rose and Neutral preserve the ivory/graphite
foundation. The sixth choice, Monochrome, uses neutral black/charcoal surfaces with a white
accent in dark mode and white/gray surfaces with a black accent in light mode. Status
colors retain their meaning across every choice.
Transitions use the 160ms fast-motion token and disappear under `prefers-reduced-motion`.

The October 2026 desktop refresh adds local command search, pinned bots, an actionable
workspace worklist, a permanent Hush assistant and transcript copy/latest controls. Inter,
Geist Mono and Instrument Sans
are bundled locally for interface text, code/keys and the wordmark respectively. Neutral
surfaces and dividers establish hierarchy. See [the desktop audit](research/grok-bot-desktop-audit.md)
for observed competitor capabilities and remaining feature gaps.

## Tokens

- Keep `apps/web/src/tokens.css` as the product's single semantic token source. `--paper`
  is the warm app background, `--surface` the panel, and `--canvas` the neutral input or
  question fill. Light surfaces pair ivory and white with the chosen accent; dark surfaces
  pair graphite with its dark-theme counterpart. Violet defaults to pale lilac in dark mode.
  `--primary`, `--on-primary`, `--primary-soft`,
  `--emphasis`, `--ink-muted` and the line tokens carry the interface. Existing `--accent` and `--accent-soft` names
  are compatibility aliases for the active `--primary` and `--primary-soft`. `--success` and
  `--success-soft` use blue. Legacy mint/sage token names resolve to the new palette,
  rather than introducing green. Research illustration accents use blue and glow uses lilac.
- Theme: `data-theme` on `<html>` — default follows `prefers-color-scheme`; appearance
  controls persist an explicit override in localStorage (wrapped in try/catch).
- Accent: **Settings → Appearance → Accent color** offers Violet (default), Blue, Bronze,
  Rose, Neutral and Monochrome as a labeled radio group. Monochrome uses the stored value
  `mono`; it also changes the foundation tokens to remove their color cast.
  `data-accent` on `<html>` selects semantic
  token values for both light and dark. The choice applies immediately and is saved on
  this device, independently of the theme or account. Only the accent name is stored;
  no preference is sent to the server. Unknown saved values fall back to Violet. If
  storage is unavailable, the choice remains usable for the current session.
- Map tokens through Tailwind `@theme inline` as today, keeping `--color-*: initial` so
  non-token color utilities cannot compile. Component recipes that are cleaner as plain CSS
  (buttons, inputs, panels, nav) belong in the product stylesheets; do not import the old
  design site's `system.css` wholesale.
- Type: Appearance offers macOS system type, Hush (Geist Mono controls and chat,
  Inter documents and Instrument Sans headings), and Default (the installed OpenCode desktop's
  Inter / IBM Plex Mono pairing). Hush remains the initial preference. The choice applies immediately
  and is saved only on the device. Font files and OFL licenses ship with the app; the
  macOS option uses the operating system font stack. No font request leaves the device.
  Noto Sans Arabic remains available as a fallback.

### Onsell mapping

The source references are Onsell's desktop `renderer/styles/tokens.css`, `fonts.css`,
`AppLayout.tsx`, `screens/Ask.tsx` and `components/AskAnswer.tsx`. Hush keeps the compact
reading scale and spacing while refining colors for its own identity. Content, bot identities
and behavior remain Hush's own.

| Element | Desktop value or treatment |
| --- | --- |
| Type scale | Caption 12/18px, UI 14/20px, body 15/24px, section 16/24px, title 24/32px |
| Radius scale | Control 10px, small 12px, card 16px, panel 20px; softly rounded bot selection and content pane |
| Navigation | 52px rail and 44px titlebar share chrome shading; the inset bot list has its own surface without a rail divider |
| Bot list | Permanent Hush entry, one command-search entry, circular portraits, quiet rounded selection and muted dividers |
| Workspace overview | Actual workspace name above flat work rows and activity filters, without an internal topbar |
| Conversation header | One 56px row with plain identity, a Skills action without a count badge, and a right-aligned Chat options menu; the titlebar has one computer toggle |
| Workspace pages | Flat section dividers and restrained controls; Teams uses one open canvas with an inline team selector |
| Workspace frame | Bot list and content form a 16px outer frame with an 8px end/bottom gutter; titlebar divider aligns with the chat edge |
| Transcript | 720px reading column; neutral user questions, unboxed assistant replies and local Hush doodles continuous behind the composer |
| Empty conversation | Suggestion chips directly above the compact composer; no central portrait, identity or heading |

## Assets (already vendored in `apps/web/public/assets/`)

- `brand/`: `logo-light.svg` / `logo-dark.svg` wordmarks, `monochrome-mark.svg`,
  `app-icon.svg`, `app-icon-192.png` (favicon → `app-icon.svg`).
- `bots/`: HUSH, LENS, SCOUT, PATCH character art, `{character}-confidential.png`. Every
  bot shares one setup, so a bot's stored character alone picks its art. A new bot's
  look starts at the next character in rotation (HUSH for the first) and is chosen
  explicitly before its first message, never derived from the bot id.
- `hush.png` (mascot still), `hush-working.gif` (working-state loop; only play while
  a real run is active; otherwise use stills).

## Plans and access

`packages/contracts/src/plans.ts` is the price and entitlement source of truth for the
desktop and public site. The launch catalog is in USD:

| Plan | Monthly | Yearly total | Bot limit |
| --- | --- | --- | --- |
| Restricted | $19 | $190 | 1 |
| Classified | $49 | $490 | 5 |
| Top Secret | $149 | $1,490 | 20 |

Every plan includes the same setup; plans differ only in bot limit and price.
Every bot runs through the Vercel AI Gateway on `HUSH_MODEL` (default
`xiaomi/mimo-v2.6-pro`) or a model its owner picks from `HUSH_MODELS` under the composer;
inference is standard, so replies carry no private-inference mark. Each bot gets a screen on its owner's one shared cloud machine (E2B, or Daytona with
`HUSH_COMPUTER_CLOUD=daytona`). An owner's bots share that machine's files, shell and
browser sign-ins (signing in once serves them all); each drives its own screen, so several
work side by side. Bots stay apart by personality and workspace, not by machine. There is
no computer choice anywhere in the product.

A monthly term lasts 30 days; a yearly term lasts 365 days and costs ten monthly prices,
about 16.7% less than twelve monthly purchases. Nothing auto-renews. These are launch
prices, not validated margins or an unlimited-usage promise. The entry price sits near
the public consumer-agent range: the official Grok pricing page lists SuperGrok at
$30/month and SuperGrok Plus at $100/month, while Manus lists Pro starting at $20/month
and $40/month. These are positioning references checked on 7 October 2026, not equivalent
compute allowances or evidence of feature superiority. See [Grok pricing](https://x.ai/pricing)
and [Manus membership pricing](https://help.manus.im/en/articles/11711111-what-is-the-current-membership-pricing-for-manus).
Provider costs, usage allowances and sustainable margins still need validation before
production billing is promised.

An active subscription is required for sending messages, starting computers and running
schedules for every bot, including the Hush workspace assistant. Regular bot creation also requires coverage, and every regular bot counts
toward its plan's limit. The canonical Hush record can be created for exploration without
a subscription and is excluded from that bot count; its compute is still gated.

The self-host default, `HUSH_BILLING=local`, is a billing simulator. Explicit Subscribe
records the selected subscription immediately but takes no payment. Displayed prices and
passing checkout tests do not establish production payment collection. A real payment
provider must be implemented and validated separately, preserving the existing privacy
boundary.

## Screens

The entrance uses a borderless setup layout on the shared neutral paper surface. A simple
brand and theme header stays above the focused content; there is no global step tracker,
outer card border, elevation or forced dark illustration. Shared controls resolve their
colors and typography through the desktop tokens. Primary buttons use primary/on-primary;
quiet buttons and focus rings use neutral line and primary tokens. Each screen stays
focused on the current account, workspace, plan or bot choice.

- **Onboarding flow**:
  Welcome `New account` → onboard (the response sets the session cookie) → Reveal →
  `Continue` marks the number as saved (`auth.confirmBackup`) → automatic workspace
  preparation → compact plan/term screen → bot name and computer screen → save the bot →
  immediately open its chat with the computer sidebar. Account screens share `AuthEntrance`; setup uses the
  same borderless visual foundation. The account number leaves app state as soon as Reveal
  is left. A returning login or launch resumes what remains: number not confirmed → Resume;
  no workspace → prepare it; no bot → quick setup; otherwise Home. Pending team invitations
  retain their explicit acceptance flow.
- **Welcome**: `Your private workspace.`, a concise introduction, then `New account`
  (primary) and `I have a number` (quiet), with account-number backup guidance nearby.
  A failed account creation says `Couldn’t connect. Try again.` After a session ends on its own
  (expired, revoked, or signed out in another tab), one muted line above them:
  `You were signed out.` A deliberate `Sign out` waits for the server, then shows Welcome
  without that line.
- **Offline**: when the first `me` cannot reach the API (network or 5xx), the entrance shows
  `Can’t reach Hush.` and `Try again` instead of Welcome. An expired session is not offline:
  it shows Welcome.
- **Reveal**: `Save your account number.` above a labeled read-only mono field. A brief
  mechanical reveal resolves to the actual server-generated number; reduced motion skips
  the animation. The warning says `Shown once. We can’t recover it for you.` `Copy` and
  `Download` are explicit backup actions; `Continue` confirms backup. Failures leave the
  number available on screen. Another tab's sign-in never interrupts Reveal.
- **Login**: `Welcome back.`, one auto-formatting mono input and `Unlock` primary, with
  the failure line `Not recognized.` in `--danger`. A refusal that is not about the number
  says so instead: `Too many tries. Wait a minute.` (rate limited) or `Can’t reach Hush.`
- **Resume**: a new account that left before confirming its number gets the Login input
  (`Account number`, `Unlock`, no `Back`) plus the quiet `Start over`, which signs out to
  Welcome. Unlocking proves the number was saved, then routes as above.
- **Workspace preparation**: after account-number backup, create `My workspace`
  automatically if the account has no workspace. Show `Preparing your workspace…` while
  waiting and `Couldn’t prepare your workspace.` with `Try again` on failure. A retry
  reuses an already-created workspace. This step creates no subscription, bot or computer.
  The owner can rename the workspace later in Teams; workspace names are user content
  and are never logged.
- **Quick setup**: one compact screen within the desktop window, with no numbered
  tracker. `Ready for your first message.` (`Choose a plan, then say hello.`) holds the
  shared plan picker, `Monthly`/`Yearly` and the full selected total. There is no bot or
  computer step: the first bot is made in chat. The initial plan is the active plan or
  Classified.
  - The action says `Subscribe & open chat`, or `Open chat` when an active plan already
    covers the choice; `Confirming your plan…` while it works. Existing coverage is reused
    without another purchase; its term is displayed and locked. `No auto-renewal` stays
    beside the selected total. A lost checkout response is reconciled from the current
    subscription before any retry purchases again. Hosted checkout hands off to its
    validated web URL; a return or reload lands in the new bot's chat once the plan is
    active, and back in setup until then.
  - Success opens Home on a new bot's chat (below); setup itself creates no bot and starts
    no computer. Failures read `Your plan couldn’t be applied. Check your selection and
    try again.` for a refused plan and `Couldn’t finish setup. Try again.` otherwise.
  - Before the actions, one quiet line says `A subscription is required to send messages
    and start computers.` It also describes `Set up later` for assistive technology.
    Explicit `Set up later` creates or retrieves the Hush workspace assistant and opens its
    chat; this path makes no billing or computer-start request and starts no model run.
    Sending, startup and schedules stay locked without an active subscription.
- **Pricing** (`Choose a plan.`): opened on demand from Home with simple brand/theme
  chrome and `Back`. The shared `PlanPicker` presents three native radio rows with plan
  name, bot limit and catalog-backed price per selected term. `Monthly`
  and `Yearly` remain compact controls; current or recommended plans are marked.
  Prices and month/year totals come from the shared catalog. Existing access expiry stays visible.
  The selected plan and `No auto-renewal` sit above the explicit subscribe, switch or extend
  action in the form, without a fixed checkout footer. `What’s included in {plan}` reveals
  optional details. Failed checkout remains recoverable; completed checkout returns to
  Home, while hosted checkout hands the window to its validated web page.
- **Shared failure line**: bot-list failure on Home and `Subscribe`
  show the single line `Something went wrong.` in `--danger` beside
  the control that failed, only while the failure state is live. Creation, chat-load,
  task-load, page-load, and skill-load failures use the recovery copy specified below.
- **New bot**: every `New bot` action, and finishing Quick setup, opens a new bot's chat
  inside the workspace, with or without a plan. Nothing is saved until its first message,
  so an explored, unsent new bot costs no room on the plan. Choosing another bot, an area
  or the overview leaves it.
  - The header reads `New bot` (then the typed name) beside the chosen look. The empty
    chat centres the bot: a large portrait, a borderless display-type field `Name your
    bot` (focused on open; Enter moves to the composer) and a radio row `Look` of the four
    characters. Conversation starters and the composer sit below as in any empty chat.
  - The first message saves the bot with the typed name, or, left blank, the opening
    words of that message (cut at a word, at most 32 characters; `New bot` if nothing is
    left), then opens its chat and sends the message there. A message that fails to send
    after the bot is saved waits in its composer.
  - Without coverage the composer is locked with `Subscribe to send messages.` and
    `See plans`. A full plan shows `Your plan holds 5 bots.` (its own limit; `1 bot` for
    Restricted) with `See plans`, keeping the name and message. Every regular bot counts
    toward the plan's limit; the canonical Hush workspace assistant is the only record
    excluded, and its compute still requires coverage. The server enforces this.
  - A bot's name renames in place: clicking it in the chat header turns it into a field;
    Enter or leaving saves, Escape keeps the old name, and a failed save keeps the field
    with `Couldn’t rename. Try again.` in the status line. Names are trimmed, 1–64
    characters, and never logged. Sub tasks keep their breadcrumb.
- **Home — the desktop workspace** (the app's main face):
  - A 44px titlebar reserves the native window controls and provides sidebar visibility,
    previous/next bot navigation, and a single computer icon. Unavailable navigation
    stays disabled. The computer toggle has an accessible show/hide name, pressed state
    and actual computer status; there are no top Chat/Computer pills. An open computer
    retains its expand/restore control.
  - A 52px rail holds Home, Teams and Settings and shares the titlebar's chrome shade.
    The bot list has its own inset surface without a line between it and the rail.
    Spaces remains below New bot and Schedule. The titlebar divider before the folder
    follows the content edge as the sidebar resizes. The sidebar starts at 268px overall and resizes within 236–396px
    using its seam or arrow keys; double-click restores the default. Width is saved on the
    device; collapse lasts for the current session. A narrow window uses a dismissible drawer.
  - The sidebar starts with the permanent `Hush` workspace assistant and `New bot`.
    `Schedule` and `Spaces` sit below it, matching New bot's Inter UI type and weight.
    Schedule acts on the selected bot; Spaces opens the shared workspace library.
    `Search workspace` opens the command palette. There is no brand heading or
    separate bot-filter input. Team and plan controls
    sit in the footer; the plan opens Pricing and the team opens Teams.
  - Bot rows follow a compact messenger layout: circular portrait, name and time above the
    preview, with a muted divider below. Rows have 10px corners and an 8px horizontal
    inset; selection uses a quiet fill and keyboard focus has a thin visible border. Each row shows its
    actual preview or working state and factual unread count. A draft suppresses the
    unread badge. Selecting a bot opens its chat and closes the narrow drawer. The row's separate status
    control opens its existing viewer.
  - `Pin` and `Unpin` move bots between `Pinned` and `Bots` groups. Only opaque bot IDs are
    stored locally. Seen marks likewise store bot IDs and sequence numbers, never message
    content; blocked storage leaves the interface usable without persistent preferences.
  - A bot's status story uses data already on screen: its catalog quip, active run, latest
    reply and, for the open chat, an available computer snapshot. The viewer retains
    previous/next, pause and close controls, keyboard navigation, focus restoration and
    reduced-motion behavior. Background previews refresh every 20 seconds while visible
    without replacing fresher open-chat data.
  - The command palette opens from `Search workspace` or Cmd/Ctrl+K. It searches local bot
    names/descriptions and workspace actions, including Home, Spaces, Teams, Settings,
    New bot and the selected bot's tools. Arrow keys choose, Enter opens, Escape closes;
    modal focus stays contained and returns to the opener. Search text is not transmitted
    or persisted.
  - With no bot selected, an open canvas shows the actual workspace name as its heading
    and an actionable worklist, without a separate inner header. `All bots`, `Working`
    and `Needs attention` filter real preview state. Rows show the next useful action,
    recorded activity and honest loading or unavailable states. The model connection is
    explicit. With no bots, the same surface offers `New bot`.
  - A selected bot has one 56px header: plain identity and actual connection/run state,
    a `Skills` action without a count badge and a right-aligned three-dot `Chat options` button. The identity
    is not a dropdown trigger. There are no conversation-header tabs or expandable
    per-row view trees. Schedule lives in the sidebar; Spaces is workspace-wide.
  - The bot list and content share an outer frame with 16px corners and an 8px end/bottom
    gutter on desktop. Narrow windows stay edge-to-edge. Reading gutters belong inside each view.
  - The conversation restores the local Hush doodle wallpaper over the neutral reading
    surface. `ChatWallpaper.tsx` renders a static SVG tile of paper characters, chat marks,
    locks, notes and tools using token color; it is decorative, noninteractive and hidden
    from assistive technology. It makes no network request. Keep contrast low enough for
    compact reply bubbles. The pattern continues behind the transparent composer dock without
    a separate background strip. Before the first message, show only concise suggestion
    chips directly above the composer; omit the central portrait, name, description and
    heading. A starter fills an empty draft and focuses the composer; it never sends or
    replaces existing text. The header and sidebar retain the saved bot identity.

### Settings and teams

- Settings has a 56px header and five horizontal tabs: `General`, `Appearance`, `Rules`,
  `Account` and `Subscription`, with General open first. Each tab opens its own section at a
  760px reading width, with 24px body gutters. One heading style names the tab and adds one
  quiet line; below it, small muted group labels sit over hairline cards of rows, 28px apart.
  A row carries a title, an optional muted description and its control at the end: the
  schedule switch, a pill-shaped select, a composer-style field or a pill button. There are
  no icon tiles in rows; glyphs stay inside buttons.
- Appearance keeps the native `Light`, `Dark` and `System` cards with miniature workspace
  previews, the six Accent color swatches, the interface font cards and the text-size track,
  each in its own group; the desktop adds a `Desktop pet` switch. General holds the
  language (English, 中文; the whole interface follows at once), the time zone (automatic,
  or a chosen zone used for scheduled tasks and dates), then `This computer`, which names this
  machine and offers `Let bots use this computer` (disabled in a browser), and, on a Mac with
  a relay, `Routing` with the `Through your Mac` link state. On the desktop an `Updates`
  region follows under a hairline: the installed version with its status line and action, a
  switch for automatic updates and one for release notes, then what is new in the version
  just installed. Language, time zone, pet, local-computer and automatic-update choices
  stay on this device; a persistence failure is announced beside its control.
- Rules is a form ("When a bot wants to… / It should Allow automatically or Ask first / Add
  rule") over the list of the account's rules, each with its policy tag and a delete button.
  Rules are stored per account, never per bot, and are injected into every bot's
  instructions; rule text is user content and never appears in an error or a log.
- Account shows the account-number row with its backup tag, the creation date and the
  workspace, then `Sign out` on its own card; it never shows the number or an identifier.
  Subscription opens with the `Plan` card: the status tag, the plan name, one line with the
  price, term and access date, the action, then a 4px meter of the term elapsed with the days
  left and the three catalog cells. `Included in your plan` lists `Bots` with `{used} of {max}`
  over its own meter and `Confidential`; `Plans` shows the three catalog tiles with the current
  one marked, each opening the plans page; `Renewal` keeps the no-renewal note. When an update
  is downloaded, a bottom-right toast shows the version and up to three notes once per
  version, with `Later` and `Restart`.
- Teams is one open paper canvas, without an internal topbar or team directory. A small
  native `Select team` control keeps all joined and owned teams accessible and changes
  only the membership view, not the account's bot or billing workspace.
- The selected team starts with its name, ownership and creation date, with one owner-only
  `Create invite` action beside the heading. `Members` and owner-only `Invitations` follow
  vertically. Flat rows carry anonymous member labels, roles and
  joined dates; owners can remove members and create or revoke single-use invitations.
  A new invitation link is revealed only after creation and copied only on explicit action.
  It stays in memory, with its secret in the URL fragment, rather than persistent storage.
- A compact inline `Team settings` row keeps renaming and membership actions secondary.
  Owners can reveal the rename form; members
  can leave. Rename focuses the input and returns focus to its trigger on save or cancel.
  Destructive confirmations, permission checks and recoverable failures remain explicit.
  Primary team actions use the selected accent, while destructive actions retain danger.

### Hush workspace assistant

- `Hush` stays above the user's bot groups and remains available through the rail and
  command search. Explicit `Set up later` during quick setup, or opening the entry later,
  creates or retrieves the account's dedicated persistent bot. Repeated opens reuse the
  same conversation. Loading and failure states are explicit, and a slow first open must
  not replace a newer navigation choice.
- The server identifies this assistant through a reserved opaque identity scoped to its
  owner, never through the editable name. An ordinary bot named Hush remains ordinary.
  It uses the existing bot repositories and account ownership checks.
- It has normal chat, schedule and enabled-skill behavior, including access to the shared
  workspace pages through the existing tools. Like any bot, its record
  can be created without a subscription and still requires a team. Sending, starting computers and
  running schedules require active coverage. Provisioning the record starts no model run
  or computer; actual model and computer availability remain explicit.
- This entry does not add cross-bot delegation, access to other bots' conversation history,
  or an orchestration engine. Those capabilities need their own contracts and validation.

### Conversation

- Keep the transcript within `--workspace-column` (720px), with body text at 15/24px and
  metadata at 12/18px. Owner messages align to the inline end in neutral `--canvas` bubbles,
  at most 85% wide, with 16px corners and 16px horizontal/10px vertical padding. Assistant
  replies are unboxed, with no decorative avatar or repeated author label. Use 16px inner
  spacing and 32px between completed turns. Wrap long text and preserve user line breaks;
  assistant text uses the safe Markdown renderer.
- The transcript scrolls independently of the header and composer. New content follows
  only while the reader stays near the bottom, including pane reflow. Scrolling up preserves
  the reading position. `Latest` appears while away, returns to the newest content and
  restores keyboard focus to the transcript. Changing bots starts at that bot's latest message.
- Stored text has an explicit `Copy message` or `Copy response` action. Copy retains the
  source Markdown, excludes tool activity, and writes only after activation. Success and
  failure have visible, accessible feedback; unavailable or denied clipboard access offers
  text-selection guidance. No clipboard reads, content logs, persistence or network calls.
- Group stored messages by their actual creation date. Show their local creation time below
  each bubble. Do not invent timestamps for an unfinished streaming reply.
- Receipt marks report evidence, not elapsed time. A stored owner message earns `Sent`.
  `Read` requires a later, durable bot reply with content and the same non-null run id.
  A queued or running request, a connection flag, or a completed run without that reply
  does not prove reading. Show `Queued`, `Replying`, `Stopped`, or `Reply failed` only for
  the matching run and its actual status; bot messages do not receive owner-delivery marks.
- A scheduled task that fires posts its instruction into the bot's own chat, and the bot's
  reply follows it like any other. The instruction is not the owner's message: it keeps the
  inline-end side but drops the owner's voice — `--canvas` with a dashed `--line-strong`
  border — and its meta reads `Scheduled · 09:00` (its stored creation time, in the reader's
  short time format) with no receipt or run mark. Its
  accessible name is `Scheduled message`. In the sidebar its preview reads `Scheduled: …`
  instead of `You: …`, without a receipt tick. The reply raises the unread badge and the
  pet's `Notifications` bell as usual.
- Stream real text into the current assistant response. An active run without visible text
  uses a plain waiting/working label, without decorative typing dots or a blinking caret.
  Actual tool steps remain available in a compact disclosure, open while working; do not
  synthesize activity to fill empty space. Respect reduced motion. A failed run shows
  `Something went wrong.`; a cancelled run shows `Response stopped.`.

### Composer and drafts

- Keep the composer in a bottom dock for every selected bot while its chat is on the stage,
  including an empty, loading, disconnected, or failed chat. Schedule, Spaces, and Skills
  replace the conversation and the dock; the draft waits in memory and returns with
  the chat. A failed chat load shows `Couldn’t load this chat.` and `Try again` in the
  conversation area without removing the draft field.
- Use a compact neutral rounded field, at least 52px high, with a 40px inline Send/Stop
  button. The textarea starts at one row and 40px high; grow with its content to 140px,
  then scroll inside it. The dock is transparent so the doodles continue behind it.
  Enter sends; Shift+Enter adds a newline. Keep this keyboard hint available to assistive
  technology without a permanent visible second row. Show status below only when needed.
  IME confirmation and held-key repeats never submit. Use the shared
  `MESSAGE_TEXT_MAX_LENGTH` limit, not a separate UI limit.
- Keep drafting possible while loading or working. Disable Send for an empty or whitespace
  draft, an oversized draft, an unavailable model, an unloaded or failed chat, and a send
  already in flight. An active run shows Stop and cannot accept another send. A disconnected
  model shows `No model connected`; there are no simulated sends or attachment controls.
  Without an active plan, every bot's composer is locked, including the permanent Hush
  assistant: drafting stays possible, Send stays
  disabled, and the status line reads `Subscribe to send messages.` beside the text button
  `See plans`. That line outranks `No model connected` and a failed send's line. A send the
  server refuses for the plan (402) restores the draft, locks the composer, and re-reads
  the account.
- Drafts stay separate for each bot in memory, survive bot switches and a trip to
  `New bot` or the plans page and back, and clear when Home unmounts, including sign-out or reload. Unsent
  drafts are never persisted or transmitted. Clear the submitted draft when sending starts
  so the owner can write the next one. On failure, restore the submitted text only if the
  field is still empty; never replace a newer draft. Keep the failure line by the composer.

### Chat options and computer

- The header's three-dot `Chat options` button opens a compact menu anchored to the right.
  It overlays the workspace without taking a column from the conversation. Use compact
  action rows for computer and connection controls, with truthful model/computer state.
  `Recent activity` is collapsed initially. It contains the last three recorded tool steps
  by label (`×2` for a repeated one; `Live` beside the heading while a run streams them), or else
  the last three messages as `Reply received`, `Message sent`, or `Scheduled` — a task's
  instruction is never `Message sent`, since the owner sent nothing. Empty activity stays
  empty: `No activity yet.` (`Loading…` until the chat is read). Escape and outside-click
  dismiss it, and focus returns to the trigger.
- Call and Slack are presentational connection controls inside Chat options. Each opens a
  dismissible dialog
  showing `Not connected` and the corresponding short connection explanation. They do not
  place a call, request microphone access, start OAuth, open a vendor site, or send data.
  Show neither a connected state nor a working integration until a real optional adapter
  exists. A modal keeps keyboard focus inside it and restores focus when dismissed.
- Computer opens a right-hand split pane alongside the conversation, with chat and its
  composer still usable. The pane is headed `**{bot}**’s computer` with one state word,
  shared by the computer icon's accessible status, the pane, and Chat options: `Not connected` /
  `Off` / `Starting…` / `Running` / `Something went wrong.` (the shared failure line).
  An off or errored computer offers `Start`; an unavailable one shows `No computer
  connected`. A start the plan does not cover (402) adds one muted line under the pane's
  head: `Subscribe to start the computer.` No fabricated desktop, screenshot, or active session: Start acts only
  through the existing computer capabilities and their real availability.
- The owner's cloud machine is shared by all their bots: the pane shows the bot's own
  screen, while the state word is the machine's: `Start` on one bot starts it for all of them, a bot
  whose computer is already running joins it without a second boot, and taking over one
  bot's screen leaves the others working.
- The live screen is a streamed desktop in a rounded frame on `--canvas`. While the bot
  works, a small cursor with an `--accent` halo shows where it last pointed; it never
  shows what the bot typed. Under the frame, one control bar carries the whole handoff:
  - `**{bot}** has control` + `Take over` — the bot holds the desktop.
  - `**{bot}** needs you` + the bot's reason + `Take over` — the bot asked for help
    (a sign-in, a code). The reason is the bot's own words, rendered as plain text.
  - `You have control` + `Return control` — the owner holds the desktop; pointer and keys
    on the frame reach it, Shift+Escape also returns control. A reason the bot sent while
    the owner already held the desktop renders under `You have control`.
  Taking over pauses a working bot: it sees no screen and performs no action until
  control returns, and after a takeover it must look again before acting. Returning
  control is explicit; an idle owner is handed back after ten minutes.
- The computer preview can expand into a full view (`Stop` beside its close control while
  a run is active). Closing that view returns to the split pane; closing the pane leaves
  the conversation in place, returns any control the owner still held, and lands keyboard
  focus back on the computer control. Render only one live screen at a time, and never change who holds
  the desktop as a side effect of opening its UI. On narrow screens, the computer may
  overlay the chat instead of shrinking it beyond usability.

### Schedule

- The bot's tasks: instructions it carries out on its own, on set days at a set time, as
  itself in its own chat. The sidebar view keeps the name `Schedule`; everything inside it
  says task. It fills the stage in place of the chat (no wallpaper, no composer) in one
  column at most 760px wide that scrolls inside itself and fits the desktop minimum
  window. Header: the heading `Schedule` and the primary pill `New task` (plus glyph),
  disabled while the list loads, without the plan, and at the cap. A loading list shows
  nothing; a failed one shows `Couldn’t load tasks.` and `Try again`. With none: a clock
  glyph over `No tasks yet.` in `--muted`.
- The list is a library table, not cards: a muted 11px header row `Task`, `Repeat`,
  `Next run` over a `--line` hairline, then airy rows split by hairlines, `--surface` on
  hover. `Task` is the instruction on one line with an ellipsis. `Repeat` reads
  `Daily · 9:00 AM`, `Weekdays · 9:00 AM`, `Mondays · 7:30 AM`, or
  `Mon, Wed, Fri · 7:30 AM`. `Next run` reads `Thu 8 Oct, 9:00 AM` (in the task's own
  zone, the year only when it isn't this one) or `Off`, with the last outcome under it in
  `--warning` when it was not a run: `Skipped: busy`, `Needs a plan`, or `Missed`. The
  whole row opens `Edit task`, with one focus ring around the row; the row is named by its
  instruction and described by its repeat and next run. A switch at its inline end
  (`Run this task`, an `--ink` track when on) turns the task on or off in place; an off
  task mutes its instruction. A failed toggle shows `Something went wrong.` under the
  instruction. Below about 560px of stage (the computer open beside it) the `Repeat`
  column folds under the instruction and the next run wraps to two lines.
- `New task` opens a native modal `<dialog>` titled `Schedule a task`; a row opens it as
  `Edit task`. It is `min(560px, 100% − 32px)` wide on `--paper` with a 20px radius over
  `--scrim`, its head and footer fixed around a body that scrolls when the window is
  short, so it fits 960×640. The icon button `Close` (×) and Escape close it, and focus
  returns to what opened it, else to `New task`, else to the heading. Focus starts in
  `Instructions`: a large rounded textarea card (16px radius, `--canvas`, 1px `--line`,
  placeholder `Instructions…`) limited by the shared `SCHEDULE_INSTRUCTION_MAX_LENGTH`,
  the message limit, since it becomes a message.
- Under it one grouped card of label-left, value-right rows split by a `--line` hairline.
  Each value is a native control drawn as quiet `--muted` text with a chevron, lifting to
  `--ink` on a `--surface` fill on hover:
  - `Repeat`: a select of `Daily` (every day), `Weekdays` (Monday to Friday), `Weekly`
    (one day), and `Custom`. `Weekly` adds a `Day` row, a select of `Monday` … `Sunday`;
    `Custom` adds a `Days` row of seven round toggles `M T W T F S S` (named `Monday` …
    `Sunday`, `aria-pressed`, filled `--ink` when on). Both start from the days the
    previous choice stood for. A saved task reads back as `Daily` (all seven days),
    `Weekdays` (Monday to Friday), `Weekly` (one day), or else `Custom`.
  - `Time`: a native time input (a new task starts at 09:00, shown on the reader's clock)
    followed by this device's zone in its everyday name, which describes the input
    (`West Africa Time`; the IANA id when the runtime has no name for it). Every save
    sends this device's IANA zone with the task (UTC when the runtime can't name a known
    zone), so a task saved from another zone moves to it.
- `Advanced` is a `--surface` pill with a chevron (`aria-expanded` / `aria-controls`),
  folded for a new task and unfolded when editing a task whose options differ from the
  defaults. Open, it shows each run option as its own rounded card row: `Use its computer`
  (a switch, on by default), `Start each run fresh` (a switch, off by default), and
  `Effort` (a select of `Low`, `Medium`, `High`; `Medium` by default). The switches are
  native checkboxes with `role="switch"`, named by their row, and the whole row toggles
  them.
- Lines above the footer, only while live: the plan gate `Subscribe to run schedules.`
  with the text button `See plans` (it closes the dialog and opens Pricing), for a new
  task or an edited task that is on; then, in `--danger`, `A bot can have 10 tasks.` for
  the cap or `Something went wrong.` for any other failed save or delete. The footer ends
  in `Cancel` (a quiet `--surface` pill) and the primary pill `Create` (`Save` when
  editing), enabled once there is an instruction, at least one day, a valid time, and a
  plan for a task that will be on. Editing adds `Delete task`, `--danger` text at the
  inline start, which swaps the footer for the question `Delete this task?` with `Cancel`
  (focused first; it hands focus back to `Delete task`) and `Delete` (filled `--danger`).
  Escape steps out of the question before it closes the dialog. While a save or delete is
  in flight the fields hold still and Escape waits. The server enforces the cap; the UI
  follows it.
- The options shape only that task's runs, read as the task stands when it fires (a task
  deleted meanwhile runs on the defaults):
  - `Use its computer`: on, the run may use the bot's computer (its own screen on a shared
    one) and boots it if needed.
    Off, the run gets no computer tools at all (its Spaces and skill tools only) and never
    boots one.
  - `Start each run fresh`: the run starts without the earlier chat as context. It still
    posts into the bot's one chat — Hush has no new chat; the model just doesn't see what
    came before.
  - `Effort` is the run's step budget: `Low` 12 steps, `Medium` 40 (what a run the owner
    starts gets), `High` 80. A message the owner types never takes a task's budget.
  - Whatever the options, a scheduled run never drives the owner's own computer
    (`Your computer`, even with access allowed), never asks the owner to take over, and
    never waits for the desktop: when the owner holds the bot's computer, its computer
    tools fail at once and the bot is told the owner is using it.
- Plan gate: any bot without active plan coverage shows one `--muted`
  line above the list, `Subscribe to run schedules.`, with the text button `See plans`; a
  save or toggle the server refuses for the plan (402) shows the same line. `New task` and
  turning a task on stay disabled; turning one off and editing an off one still work. A
  full list shows `A bot can have 10 tasks.` there instead. The permanent Hush assistant
  follows the same subscription gate.
- A task fires on the server, never in the app: at its time, on its days, in its stored
  zone, at most once a day, as the bot working in its own chat (see Conversation). A local
  time skipped by a clock change fires right after the gap; a repeated one fires once. A
  bot already mid-run gets ten minutes of retries, then the occurrence is `Skipped: busy`;
  an occurrence more than an hour late (the host slept or was down) is `Missed`, never a
  burst of catch-up runs; a lapsed plan records `Needs a plan`.
- Privacy: the zone is the device's at save time, stored on that task only — never on the
  account or the device, never logged; its everyday name is worked out on the device and
  only shown. It is the one coarse location hint Hush keeps, and only because a task needs
  a wall clock. Instructions are user content: never logged, never in events or errors.
  Unsaved dialog text lives only in the open dialog and is never persisted.
- Reduced motion: the switches, chevrons, day toggles, select and row fills transition
  over `--duration`, which reduced motion zeroes; nothing else animates.

### Spaces

- Workspace knowledge, shared by the owner and every bot they own: spaces, each
  holding nested markdown pages. The app-level Spaces entry opens the pages
  library and fits the desktop minimum window; opening a page replaces the library with
  that page. There is no page tree.
- The library is one open canvas, without an inner topbar or directory. Its `Spaces`
  heading, factual page count and accent `New` action sit directly in the content.
  `New` opens `New page`, `New space` and `From template`. A native `Space` selector offers
  `All spaces` and each space, with page counts. Beside it is a persistent `Search pages`
  field (at most `PAGE_SEARCH_QUERY_MAX_LENGTH`). Typing searches every page's title and body after a 250ms
  pause (at most 50 matches); Escape clears it. While searching, the templates hide and
  the rows are the matches, still narrowed by the selected space and filter.
- Beside search: the icon button `Filter`, opening `Edited by anyone` /
  `Edited by you` / `Edited by bots` as checked menu items (an `--accent` check; a
  narrowing filter adds a small `--accent` dot to the button), a hairline, and the icon
  buttons `Grid view` / `List view` (`aria-pressed`). The layout is a per-device
  convenience in localStorage — only the word `grid` or `list`, wrapped in try/catch.
- With a space selected, a `…` icon button `Space options` beside the selector opens
  `Rename space` and `Delete space` (`--danger`). Rename replaces the selector with an input
  `Space name`: Enter or leaving renames at once, Escape or a blank or unchanged name
  keeps the old one, and a refused rename goes back. Delete asks
  `Delete this space and all its pages?` with `Cancel` and `Delete` (filled `--danger`),
  then returns to `All spaces`. `New space` adds an input `Space name` holding `Notes`
  beside the selector, focused and selected; Enter or leaving creates the space and selects it,
  Escape cancels, and a blank name creates nothing.
- Menus (`New`, `Filter`, `Space options`, `Page options`) open under their button on
  `--surface` with an 8px radius: arrow keys, Home, and End move; choosing or Escape closes
  and returns focus to the button; Tab or a press outside closes.
- `Start with a template` is a collapsible disclosure, also reachable from `New` →
  `From template`. Compact, flat choices pair a muted glyph with the template name:
  `Your guide to pages`, `To-do list`, `Project tracker`, `Weekly update`, `Meeting notes`
  and `Reading list`. Each is local markdown in
  `lib/page-templates.ts`, inside the preview's subset with no links, images, or HTML;
  nothing is sent until one is chosen. A template becomes a page titled with its name — in
  the selected space, else the first space, else a new space `Notes` — and opens in
  Preview. `New page` follows the same rule with a page titled `Untitled`, opened in Edit
  with its title selected. Hiding the templates is a per-device localStorage flag
  (try/catch); focus moves to the space selector.
- List view: a fixed table with a muted header row `Name`, `Space`, `Edited by`,
  `Last activity` over a hairline, then compact rows split by hairlines, a quiet fill on
  hover, most recently edited first. `Name` is a page glyph in `--accent` inside a 28px
  rounded square (`--canvas`, 1px `--line`) and the title; a subpage is its own row with
  its parent's title beside it in `--muted`. `Edited by` reads `You` or `Bot`;
  `Last activity` reads `now`, `5m`, `1h`, `3d`, `1w` (up to four weeks), then a short
  date (`8 Oct`; the year only when it isn't this one). The whole row opens the page, with
  one focus ring around it. Grid view: compact 8px-radius cards with the glyph,
  the title (two lines at most), and `{space} · {age}`.
- A loading library shows nothing; a failed one shows `Couldn’t load pages.` and
  `Try again`. With no pages in view: `No pages yet.` in `--muted` under the templates; a
  search with no match: `No pages match.`; a failed search: `Something went wrong.`.
- In narrow workspaces the controls wrap, search remains visible, and the table drops
  `Edited by`, then `Space` at its smallest width. The breadcrumb keeps its last two steps.
- An open page has a top bar: the icon button `Back to pages` (back to the library on the
  space it came from, focus on the page's row) and a breadcrumb,
  `<nav aria-label="Breadcrumb">`, reading `All / {space} / {parent…} / {page}`; every
  step but the last is a button back to that tab or page, and the last is
  `aria-current="page"`. At its inline end: a segmented `Edit` / `Preview` pill
  (`aria-pressed`) and the `…` icon button `Page options` with `Add subpage` and
  `Delete page` (`--danger`).
- Then the title, a large borderless input `Page title` (`--canvas` and a hairline on
  hover or focus; Enter moves to the body; a blank title never saves and reverts on
  leaving), and one small `--muted` status line: `Saving…` while text is unsaved, `Saved`
  after a save, otherwise `Edited by {bot}` or `Edited by you` with a relative time
  (`Edited by you · 5 minutes ago`). The body follows: in Edit a monospace textarea `Page`
  (at most `PAGE_BODY_MAX_LENGTH`) on `--canvas` that grows with its text; in Preview the
  rendered markdown, or `Nothing here yet.` for an empty page. Last comes `Subpages`: a
  muted heading over a hairline, the child pages as rows (glyph, title, age) that open
  them, and the text button `Add subpage`, which makes an `Untitled` child and opens it in
  Edit with its title selected. A failed page load shows `Couldn’t load this page.` and
  `Try again`. Focus moves to `Back to pages` on opening a page only when it was lost on
  the way; a page the owner just made takes it at its title.
- `Delete page` asks `Delete this page and its subpages?` (`Cancel` / `Delete`, filled
  `--danger`), then opens the parent page, or the library. Delete confirmations are native
  modals: focus stays inside, Escape cancels, and focus returns to the opener.
- Autosave: a page saves about 800ms after the last keystroke, and at once on blur, on
  opening another page, and on leaving the page or the view, against the revision it was
  read at. The bot's writes always apply; the owner's saves never overwrite one silently.
  When the bot changed the page meanwhile, a `--warning` line on `--warning-soft` replaces
  the status: `{bot} changed this page.` with `Load theirs` (show theirs, drop mine) and
  `Keep mine` (save mine over theirs). Autosave waits until one is chosen. A bot edit that
  arrives while nothing is unsaved simply replaces the text. A page left during a conflict
  keeps the owner's text in memory and shows the conflict again on return. A failed save
  or delete shows `Something went wrong.` in the status line.
- Limits show as one muted line at the top of the library or, on a page, above
  `Add subpage`: `This workspace has 20 spaces.`, `This space is full.`, `Pages nest 4 deep.`
  Any other failed action shows `Something went wrong.` in the same place. The server
  enforces every limit; the UI follows it.
- A CMO's product Space has a fixed structure (see `docs/bot-templates.md`): four sections,
  **Strategy · Channels · Content · Measure**, each holding fixed pages. The API marks them
  with `role`. With that Space selected, the library lists it by section instead of by date:
  each section is a `<section>` headed by an `h2` in the `Collections` heading style with its
  purpose beside it in `--muted` caption type (`Who it’s for, how it sounds, and the plan.`,
  `Where it shows up, and the rules there.`, `Articles, video plans and site fixes.`,
  `What happened, and what to try next.`) and a `+` icon button `Add page to {Section}`,
  which makes an `Untitled` page at the end of the section and opens it in Edit. Under the
  heading come the section's own pages, fixed pages first in their fixed order, as the
  usual cards or rows; a card's collection line reads the section, its meta line adds
  `· 12 pages` when pages sit under it, and the table drops its `Space` column. Root pages
  that are no section follow under `Other pages`, newest first, only when there are any.
  From 180 pages a muted line reads `This Space holds {n} of 200 pages.` A Space whose pages
  carry no `role` (an older API) stays the flat list. Search there works as anywhere else.
- In that Space the `Recent` / `By bots` / `By you` filters and `Documents` give way to the
  structure (everyone's pages show), the templates disclosure is hidden, `New` offers only
  `New page` and `New space`, and `Space options` only `Rename space`: the Space stays
  while its CMO does. On a section or fixed page the title is `readonly`
  (`aria-readonly="true"`) and `Page options` has no `Delete page`; its text stays editable.
  Any other page of the Space gains `Move to Strategy` / `Channels` / `Content` / `Measure`,
  which files it with its subpages at the end of that section (a section it sits in
  directly is not offered; a move past the depth limit shows `Pages nest 4 deep.`). The
  server refuses what the UI hides, and an owner's move never lands before the fixed pages.
  The breadcrumb follows the structure: `All / Example Co · Marketing / Content / Media /
  Launch week`.
- With a ready CMO's Space selected (and no search), `fieldset.spaces-quick-filters`
  `Marketing views` offers **Pages**, **Library**, **Calendar** and **Results**
  (`aria-pressed`) where the page filters were; it wraps onto two lines on a narrow library
  and never scrolls sideways. The choice is a per-device convenience under localStorage
  `hush-cmo-view` (the word only, try/catch), Pages by default, and a request may open a view
  (`openTemplateSpace(spaceId, pageId?, view?)`). Search sets the switch aside. The grid and
  list tools lay out Pages and the Library only. Pages is the section list above and reads
  nothing more; the other views read the CMO's ledger and its Space (one store, so every view
  and the item pane agree) only while one of them, or an item from it, is open.
- **Library**: everything the CMO made, as it will show where it goes. Needs you, Going out
  and Shipped are the Feed's own sections (`feed.get`, through the Feed's one store), so the
  Feed and the Library always agree; Drafts (post blocks on pages, article and video pages
  under Media) and Archived (skipped, expired, outdated) come from `marketingSpace.get` and
  hide, chips and all, when it is missing (an older API). A `.cmo-filters` row holds status
  chips `All · Needs you · Going out · Drafts · Shipped · Archived`, each but All with a
  tabular `--ink-muted` count under the chosen channel, and the `Channel` menu (radio items,
  `All channels` then only the channels present: X, LinkedIn, Reddit, Hacker News, Threads,
  Instagram, Email, Articles, Site fixes, Video, Other). Each group is a `<section>` headed in
  the Collections heading style with its count; it shows twelve, then `Show {n} more`.
  Archived waits behind a toggle (`aria-expanded`) unless it is the chosen status.
- A Library card (`article.cmo-card`, the `.spaces-card` frame: a hairline, the small
  radius, `--surface`, a 2px lift on a hovering pointer only, `--primary` when its item is
  open, a `Highlight` outline in forced colors) reads: the
  network's letter tile (`PlatformMark`, or the channel glyph), the channel name, the status
  badge from `receiptBadge` (soft and borderless: Needs you on `--warning-soft`, Going out on
  `--primary-soft`, Posted and Published on `--success-soft`, Failed and Removed on
  `--danger-soft`, but `Taken down` by the owner untinted; `Draft` and `Video plan` for page
  entries) and the hold chip from `marketingNeedLabel` (none for a code it doesn't know),
  amber on `--warning-soft` for `Sensitive`, `Check this` and `Missed its time` as in the
  Feed; then the real `PostPreview` or the
  article's search result, shown at 0.8 scale on a `--canvas` stage, `inert`, clamped to
  300px with a fade; then the title (`h3 > button.cmo-card-open`, whose `::after` covers the
  card) and one `--ink-muted` caption line (`To X · About $0.02`, `You post it`,
  `To {blog}`, `{time} · Live`, `On {page} · approved`, `On Media`). A shipped post's
  preview dates itself (`Oct 11`) where one still to go says `now`. Video plans, fixes and
  outreach are plain cards (title, then text). The list layout is the pages table with
  `Name`, `Channel`, `Status`, `When`. States: `Loading the library…`;
  `Couldn’t load the library.` with `Try again` (only when the ledger read fails);
  `Drafts and posts show up here.`; `Nothing matches.` with `Clear filters`.
- **Item pane**: a card opens its entry beside the Library on the document surface (or in
  its place on a narrow window), with `Back to library`, the breadcrumb
  `All / {space} / Library / {title}` and `Expand document`. The title sits in the page
  title's style, then `{Group} · {Channel}`, then (going out or shipped) whose say-so it went
  under: `Under your autopilot`, `You approved {time}`, `On a card` or
  `Under your drafts grant`; a draft's page instead (`On Campaign · approved`). Under a
  hairline a ledger row is the Feed's own row (its own title steps aside under the pane's,
  and a narrow pane lays it out as the Feed's narrow stage does), chosen by
  `feedRowKind` with the Feed's shared actions: a proposal or an autopilot post in Going out
  is `FeedPost` (Post, Edit, Not now; Stop, Edit, Post now with
  `Goes out 2:30 PM · in 1 h 40 m`); anything else is the full preview, then `FeedReceipt`
  (Retry, Take down, Open). The Autopilot card itself stays in the Feed. Archived shows the
  preview only; a draft, article or video plan its preview and `Open page`, which opens the
  page in Preview. An entry gone from the ledger reads `No longer here.` with
  `Back to library`. Escape closes the pane and focus returns to the card; Escape in Take
  down's dialog closes only the dialog, and in an open editor keeps what was typed. After
  Stop, Post now or Take down, focus stays with the row wherever it now stands, in the pane
  as in the Feed. Toasts are the Feed's (`.cmo-feed-toast`).
- **Site fixes** are listed by page: a page of the owner's site is one Library entry
  (`fixes:{page}`, titled by its address, `example.com/pricing`), in the group of its most
  pressing fix, its card previewing the page as a results page lists it after its fixes
  (`SerpPreview`, unchanged, at the cards' 0.8 scale) and its meta line counting them
  (`3 fixes · You post it`). Its pane is the fixes card's document over ledger rows
  (`lib/fix-pages.ts` holds the rules both read, so a page shows the same result in each):
  `Desktop` / `Mobile`, the result with `Now` / `After` (After only once nothing waits; a fix
  the owner set aside is no part of After) and its length meters, then each fix, oldest first:
  its kind (`Title`, `Meta description`…), its reason, its text before and after
  (`marketing-diff`), and the Feed's own row with the fix in place of a post (Copy, I posted
  it, Not now) or, once done, its receipt; a skipped or expired one says so. An older row
  without the structured fix reads its change back from its text; one that can't be read
  shows its text as it is and stays a card of its own.
- **Calendar**: one week at a time, Monday first, in the reader's zone (`effectiveTimeZone`).
  Its head holds `‹` / `›` (`Previous week` / `Next week`), the week as an `h2`
  (`Oct 12 – 18`, from `formatRange`, with the year only when it isn't this one), `Today`
  (quiet, only away from this week; it returns focus to the range) and, at the end,
  `{n} need you` on `--warning-soft` (`1 needs you`): proposals and handoffs with no time,
  or a time past the weeks the Calendar reaches, among them a post autopilot handed back on a
  pause, counted as the Library lists them (a page's fixes once); it opens the Library
  filtered to Needs you. It reaches from last week to two weeks
  ahead, the span the ledger and the runs it holds cover, and the arrows disable at either
  end (focus moves to the way back). The week is `ol.cmo-week`: seven `li.cmo-day` columns
  under one hairline frame, each an `h3` (`Mon 12`, the full date and `today` for a screen
  reader; today with a `--primary` top edge) over its entries in time order. An entry is a
  `button.cmo-entry-open` (`data-item`, the Library's key, so it opens the item pane and
  Escape brings focus back to it) with the network's tile, its time on the 12-hour clock and
  its title on up to two lines, plus a liveness dot once out, filled while live and an empty
  ring once removed (`Live` / `Removed` for a screen reader, which also hears the
  `receiptBadge` word and any hold chip). Shipped sits at `publishedAt` (a failed send when
  it failed) on `--canvas`; going out at its `goesOutAt` (now once sending) on
  `--primary-soft` with a dashed edge, an autopilot post at its `scheduledFor`; waiting on
  the owner at the time it carries, on `--warning-soft` with a solid edge; removed and
  failed on `--danger-soft` in `--danger`, with their `receiptBadge` word (`Failed`,
  `Removed`) under the title so the state never rests on red alone. Slot runs still
  ahead sit muted between them with no fill (`8:37 AM Social run`). Notices above the week:
  `No model connected.` and `Needs a plan`, each hiding the runs. An empty week reads
  `Nothing this week.` Loading (`Loading the calendar…`) and failure
  (`Couldn’t load the calendar.` with `Try again`) follow the Library's; on an older API
  without the Space read the ledger still shows, without runs. Below 760px of its own width
  (`@container calendar`) the week becomes an agenda: a row per day that holds anything, and
  today (marked at its start edge), the day beside its entries. Fills drop in forced colors;
  the edges, outlines and words still carry the state.
- **Results**: the weekly review first (the Feed's own This week card, `WeekCard`, hidden
  until a review exists), then `dl.cmo-results-strip` (`Out this week`, `Live` and `Removed`
  over the last 12 weeks, `Edit-free`, `—` before any approval), `Out per week` as twelve
  bars on the chart tokens (`--chart-bar` for this week, `--chart-bar-muted` before it,
  `--chart-grid`, `--chart-label`), labelled axes, each bar named in words, a table beside
  it and the channels' totals; `Search and visits` from the owner's own Search Console and
  Analytics only: three small inline-SVG line charts (Clicks, Impressions, Visits), each on
  its own round axis (`7-day total`) over the 90 days to the newest reading, each point the
  7 days to its day (rows are never summed), a 2px `--chart-line` broken wherever a day has
  no reading (never drawn through as 0), a ringed dot on the newest, Mondays four weeks
  apart on the time axis, and its newest total with the change on the reading exactly a
  week before (`+8.1% vs the week before`; `No change` stays muted). A pointer or the arrow
  keys (the plot is a `slider` over the days, its value said in words, `7 days to Oct 13:
  120 clicks`) move a hairline and a small card; the `Table` under them lists every reading.
  A figure no connected property reads (visits with Search Console alone, clicks and
  impressions with Analytics alone) says `No reading` with no chart, and `—` in the table.
  `Connect Google in Settings to see search and visits.` without them, `Search and visits
  show after the next Measure run.` before the first reading. `What worked`, the top five by
  visits then clicks from each item's latest reading, each opening its item pane (a site fix
  opens its page's fixes; `Figures arrive a week after something goes out.` until then);
  then the Experiments and Results pages the review writes, each with `Open page`. States:
  This week shows from the ledger whatever the figures do; `Loading results…`, `Couldn’t
  load results.` with `Try again`, and `Nothing has gone out yet.` Every number shown is one
  that was measured.
- A post block on a CMO Space page (```` ```post channel="x" title="…" ````, see
  `post-fence.ts`) previews as the real post on a `--canvas` stage, with `Approved` on a draft
  code kept from an approved card; Edit shows its text; a block that breaks the grammar is
  code, and chat and other Spaces show it as code. The page's markdown rules live in
  `@scope (.markdown) to (.cmo-post-block)`, so nothing of the page's type reaches a post. A
  CMS never receives post blocks (`markdownToHtml` leaves them out).
- Preview is a hand-written renderer of a safe subset, straight to DOM elements:
  headings `#` to `###` (one level below the app's own headings), paragraphs, `-` / `*` /
  `1.` lists with one nested level, task items `- [ ]` / `- [x]` as disabled checkboxes,
  `>` quotes, fenced code, inline code, bold, italic, links, and `---` rules. Links, in
  `--accent`, open outside the app (new window, `noopener noreferrer`) and only for http,
  https, and mailto; any other link stays text. Raw HTML stays text, and an image is only
  its alt text: a page never makes the app fetch anything.
- Every bot searches, reads, and writes the same workspace pages through its tools; its steps show
  only their labels (`List spaces`, `Search pages`, `Read page`, `Write page`,
  `Create space`), never a title or text. Every page records who last edited it. When the
  bot changes a space during a run, an open Spaces view re-reads the library, any search,
  and the open page (leaving a page whose space is gone); that event carries only the
  space's id and reaches all of the owner's bot streams. The library and search answers carry page summaries, never bodies; a body
  travels only when one page opens. Spaces cost no compute and are never plan-gated.
- Ownership is the account's owned team. Owner APIs take no bot or team selector; joining
  someone else's team grants no document access. Bots resolve their owner's team before
  using tools. The shared write lock and 20-space cap apply to the workspace; page limits
  and revision checks remain unchanged. Skill starter pages enter the same library.
- Spaces and pages reference the workspace directly, so removing a bot does not delete
  documents. Existing Postgres data must use the reviewed backfill in
  `packages/db/prisma/upgrades/workspace-spaces.sql`, following `packages/db/README.md`.
- Privacy: space names, page titles, page bodies, and search text are user content — never
  logged, never in events or errors. Pages the bot wrote are data, not instructions: the
  bot is told so, and the app renders them as above. Unsaved page text lives in memory
  only; localStorage holds only the layout word and the templates flag.
- Reduced motion: chevrons, tab and row fills, the folding search, menu and card hovers,
  and the segmented control transition over `--duration`, which reduced motion zeroes;
  nothing else animates.

### Skills

- What the bot knows how to do. A skill is a playbook, the method the owner chose for one
  kind of work, which the bot reads when the work calls for it, plus a starter kit offered
  once, when the skill is added. Skills stay dynamic: the owner adds them, turns them off
  and on, or removes them at any time, and the bot follows from its next run. They come
  only from the built-in library, the single source
  `packages/contracts/src/skills-catalog.ts` (`@hush/contracts/skills`, free of zod): no
  custom or imported skills, and none shared between bots. They are only ever called
  skills, in copy, code, and docs.
- It fills the stage in place of the chat (no wallpaper, no composer), with a fixed
  `Skills` header and a factual enabled count inside this view. The conversation-header
  entry is simply `Skills`, without a badge. The body scrolls within a reading width of
  at most 1040px; a failed load shows `Couldn’t load skills.` and `Try again`.
- `On {bot}` shows installed skills as flat rows in the order they were added, with a
  factual added count and controls at the inline end. A divider separates `Library`, the
  remaining catalog skills. `Search skills` filters that local library by name,
  description and capability; the query is neither transmitted nor persisted. The found
  count is announced. No matches offers `Clear search`, restoring focus to the field.
  When every skill is installed, `Library` reads `Every skill is on {bot}.`
- Library cards use a 10px radius on `--surface` with a 1px `--line` border, in columns
  at least 270px wide: icon, name and action share the first row, followed by the description in `--muted`
  (at most `SKILL_DESCRIPTION_MAX_LENGTH`, 110 characters, about two lines), and the
  chips. The library holds `Chief of staff`, `Researcher`, `Note keeper`,
  `Inbox manager`, `Sales outbound`, `Talent scout`, `Expense manager`, `Bug triage`,
  `Account manager`, and `Paid media`; their descriptions, playbooks, and starter kits
  are the catalog's text, not repeated here.
- Icons are pixel art in the blocky style of the Hush mark (`lib/skill-icons.tsx`): one
  16×16 map per skill drawn as SVG rects with crisp edges, at whole multiples of the grid
  (32px in a 40px tile on cards, 48px in a 56px tile in the dialog).
  Each skill has a tone: the icon's pixels take the tone and `--canvas`, and its tile the
  tone's `-soft` fill (`--surface` for `--ink`). Calendar with a tick (`--accent`),
  magnifying glass (`--success`), ruled notepad (`--warning`), envelope (`--danger`),
  paper plane (`--ink`), a person with a spark (`--accent`), coin (`--success`), beetle
  (`--warning`), briefcase (`--danger`), climbing bar chart (`--ink`), in library order.
  Icons are decorative (`aria-hidden`).
- Capability labels name what a skill works with: `Computer`, `Spaces`, `Schedule`, and
  `Asks you`, each with a 12px line glyph and muted text, without extra filled badges.
- A library card is one target: its `Add` control (plus glyph, named `Add {skill}` and
  described by the description) stretches its hit area over the whole card. Hovering the
  card lifts its border to `--line-strong` with a quiet paper fill; focus draws one ring around the card. Pressing
  anywhere on it opens the add dialog.
- A card on the bot carries a switch, named `Use {skill}` and described by the
  description (the Schedule switch: an `--ink` track when on), and the `…` icon button
  `{skill} options`, which opens `View playbook` and `Remove skill` (`--danger`) like the
  Spaces menus. A skill turned off stays on the bot with a muted, grey icon and readable
  name, description and capability labels. While a toggle or removal is in flight the
  card's controls hold still; a failed one shows `Something went wrong.` in `--danger`
  under the card.
- `Remove skill` swaps the card's description and chips for the question
  `Remove {skill}? Its tasks and pages stay.` with `Cancel` (a quiet `--surface` pill,
  focused first) and `Remove` (filled `--danger`). Escape or `Cancel` steps out and hands
  focus back to `{skill} options`. A removed skill returns to `Library` with focus on its
  `Add`; the tasks and pages its starter kit made stay, since they are the owner's. Adding
  it again later offers its starter kit again.
- The add dialog wears the `Schedule a task` frame: a native modal `<dialog>`,
  `min(560px, 100% − 32px)` on `--paper` with a 20px radius over `--scrim`, its head and
  footer fixed around a body that scrolls when the window is short, so it fits 960×640.
  The head is the skill's large tile, its name as the dialog's title, its description (the
  dialog's description), and its chips, with the icon button `Close` (×) at the inline
  end. In the body:
  - `Playbook`, a `--surface` pill with a chevron (`aria-expanded` / `aria-controls`),
    folded at first. Open, it shows the playbook in a rounded `--canvas` card, rendered by
    the Spaces preview renderer (the same safe subset: no HTML, no images, links only out
    of the app), without its own top heading, since the dialog already names the skill.
  - `Starter kit`, a `--muted` legend over one rounded card of rows split by hairlines.
    Each row is a drawn checkbox (20px, 6px radius, `--line-strong` edge; filled `--ink`
    with an `--inverse` check when ticked), a label, a `--muted` detail on one line, and a
    glyph at the inline end. A suggested task is labelled by its instruction's first line
    (`Prepare my morning briefing.`) over its repeat (`Weekdays · 8:00 AM`, on the
    reader's clock), with a clock. The space is `{Space} space with {n} pages` (`page`
    for one) over its page titles joined by ` · `, with a stack. Every row starts ticked.
  - The plan gate: on a bot on a plan-gated computer without an active plan, the task rows
    are unticked, disabled and dimmed, and one line follows the card: `Tasks need a plan.`
    with the text button `See plans` (it closes the dialog and opens Pricing). The space
    stays on offer.
  The footer ends in `Cancel` (a quiet pill) and the primary pill `Add skill`, `Adding…`
  while in flight; it adds the skill even with nothing ticked. A failed add shows
  `Something went wrong.` in `--danger` above the footer, and changing a pick clears it.
  Focus starts on `Add skill`. Escape, `Close`, and `Cancel` close the dialog and return
  focus to what opened it, else to the heading; while an add is in flight the picks hold
  still and Escape waits.
- `View playbook` opens the same dialog read-only: the head, the playbook already open in
  its card (no `Playbook` pill, no starter kit), and a footer of `Close` alone, which
  takes focus first.
- After an add the dialog closes, the card moves up to `On {bot}` with focus on its
  switch, and a status line on `--surface` with a 12px radius opens the content:
  `{skill} added.`, plus the underlined text buttons `See tasks` when tasks were created
  and `See pages` when pages were, which open Schedule or Spaces. When the server skipped
  part of the kit, a `--muted` line follows: `Some tasks need a plan.` with `See plans`,
  or `This bot has no room for more tasks or spaces.` The line stays until the next add,
  the removal of that skill, or leaving the view.
- On the server, adding turns the skill on at once and then makes the picked kit through
  Schedule's and Spaces' own paths, as the owner's: each chosen task in this device's zone
  (sent only when a task is chosen), with `Use its computer` on only for a skill that uses
  the computer and the other options at their defaults; and a new space with the starter
  pages, `Edited by you`. A plan refusal or a full task list stops the remaining tasks;
  a workspace with no room for another space skips it; the skill is added either way. Adding a
  skill the bot already has turns it on and makes nothing. Skills cost no compute and are
  never plan-gated; their starter tasks follow the Schedule plan gate on every computer
  type. The server enforces all of this; the UI follows it.
- The bot always sees its enabled skills, never their playbooks, in its instructions: one
  stable paragraph listing each as `- {name} ({id}): {description}` in the order added,
  saying that each playbook is the method the owner chose for that kind of work and to
  read it before starting work that matches. It appears only while a skill is on and
  changes only when the skills do, so the prompt prefix stays cacheable. The bot loads a
  full playbook with the `skill_read` tool (`{ skillId }`), offered only while it has at
  least one skill on; it returns the playbook of an enabled skill, and anything else
  fails with `That skill isn't on this bot.` Like the Spaces tools it never needs or
  boots a computer and works in scheduled runs and on a bot without one. A run reads the
  bot's skills once at its start: a switch flipped mid-run counts from the next run. Its
  step shows only the label `Read skill`, never which skill or its text.
- Privacy: names, descriptions, and playbooks are first-party catalog text shipped with
  the app, not user content, and never fetched from anywhere; even so, a playbook goes
  only to the model, never into logs, events, or errors. A bot's skills are stored as the
  skill's id, on or off, and when it was added: no text, and nothing on the device (no
  localStorage). What a starter kit creates is the owner's content from then on, under
  the Schedule and Spaces rules unchanged: instructions, space names, page titles and
  bodies, and the zone are never logged, never in events or errors. The bot's rule that
  web pages, files, command output, and Spaces pages are data, not instructions, also
  stands: the one tool result it follows as method is a playbook, which comes only from
  the catalog through `skill_read`, never from a page or the web.
- Reduced motion: card borders, the `Add` pill's fill, an off card's dimming, the switch,
  the checkboxes, and the `Playbook` chevron transition over `--duration`, which reduced
  motion zeroes; nothing else animates.

## Desktop pet

- A send from the pet's input that the plan refuses (402) keeps the draft and shows one
  line above the pill: `Subscribe to send messages.` Editing the draft clears it. A refused
  session still turns the pet back into the mascot alone.

## Desktop chrome (`apps/desktop`)

- `titleBarStyle: 'hiddenInset'` with native traffic lights aligned to the 44px titlebar.
  The initial native window background follows the selected light/dark paper appearance.
- Window `minWidth 960, minHeight 640`.
- The web app adds `is-desktop` to `<html>` when running in Electron (UA contains
  `Electron`): the app toolbar reserves the native traffic-light area. The sidebar begins
  below it, and the app toolbar + chat header become drag regions (`-webkit-app-region: drag`; interactive children
  `no-drag`).
- Keep the existing security posture untouched (sandbox, origin lock, URL policy).

## Rules

- Every visible word is UI. Keep labels concise and show advanced capability progressively.
- RTL: the system is logical-property based (`inset-inline`, `margin-block`); use logical
  properties in new CSS so the Arabic pass later is cheap. Do not add a language switcher
  now.
- The mascot's speech-bubble jokes stay OUT of v0 product UI (system README: they are
  visual metaphors, not controls); character art only.
- Accessibility: focus-visible ring everywhere interactive; `prefers-reduced-motion`
  respected; name buttons concisely (`aria-label` only when text is absent).
