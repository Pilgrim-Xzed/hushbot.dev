# Grok Bot desktop audit and Hush design direction

Grok Bot makes an agent feel like a familiar conversation: a quiet bot list, a compact
composer, expressive avatars, and a computer close at hand. Hush should combine that ease
with a clearer view of ongoing work, fast keyboard navigation, readable controls, and its
existing privacy guarantees. Onsell's desktop supplies the typography and layout foundation;
Hush uses neutral light and dark surfaces with a selectable accent, defaulting to Monochrome.
Grok supplies the observed feature comparison. Visual polish alone does not establish
feature or performance superiority.

## Scope

Inspected the installed Grok Bot desktop app, version 0.68.1, through native computer use
on 7 October 2026. The inventory below distinguishes opened surfaces from visible entry
points. No messages were sent, integrations connected, recordings started, settings saved,
or destructive operations run. Account content, screenshots, identifiers, credentials, and
private service URLs are deliberately excluded from this repository document.

This is an inventory of the accessible desktop interface, not a claim that every backend
capability works. Voice, billing, external integrations, publishing, and destructive actions
require separate functional validation. The initial inventory did not benchmark animation
timing or latency; the computer follow-up below records a separate local measurement.

## Computer interaction and latency follow-up

A later native-app inspection opened Grok's live computer preview and expanded desktop.
Its embedded remote desktop identified itself as noVNC. At the time of inspection Hush
read a multipart JPEG stream into a canvas; the replacement described below now requests
changed regions. Both provide a chat-adjacent preview and explicit takeover.
Observing noVNC establishes the client transport, not Grok's encoder configuration or a
performance advantage under every workload. [noVNC](https://novnc.com/info.html) is a
WebSocket VNC client; a Hush implementation could remain self-hosted and provider-neutral.

Grok's documentation describes a persistent computer shared by an account, a separate
screen per bot, and setup that continues while the owner starts chatting. It recommends
connected apps where available. Hush also has separate bot screens, but many desktop
tasks currently use screenshot, model and input round trips. See the official
[computer guide](https://docs.x.ai/grok-bot/computer-and-apps) and
[getting-started guide](https://docs.x.ai/grok-bot/get-started).

The Hush loop has no blanket sleep between agent steps. `computer_act` now returns a fresh
verification screenshot with its action result by default; `observe: false` opts out when
no visual result is needed. This removes the extra model decision turn previously needed
to request `computer_observe`. Multi-action tool batches still execute separate input
requests so takeover can stop the bot between actions. A future browser or connector tool
can reduce further round trips for supported tasks; it must remain optional behind the
existing provider boundaries.

The same public-site navigation was inspected in both installed apps. Hush encountered
a human-verification page; Grok's observed session did not. A development hot reload also
interrupted Hush's inspection. These runs are not a controlled end-to-end speed comparison.
No verification challenge was completed and no account-specific remote URL or content is
included here.

A separate synthetic test used a temporary local microsandbox, which was removed afterward:

| Measurement | Result |
| --- | --- |
| Warm input | 2.2 ms median; 2.8 ms p95 |
| Input while streaming | 6.4 ms median; 28.1 ms p95 |
| Screenshot at 1280 px | 78 ms median; 138.6 ms p95 |
| Warm stream first bytes | 131 ms |
| Cold named-screen first frame | 691 ms |
| Animated terminal stream | 82 JPEG frames over 3.38 s; about 24 fps and 4.7 Mbps |

These are small local provider measurements, excluding model inference and the user's
internet path. They demonstrate that local input can be fast while full-frame streaming
is comparatively bandwidth-heavy. The legacy server caps streaming at 24 fps and
1440 px width, with JPEG quality 80. Server and client retain the latest pending frame,
but that does not remove bytes already queued in the network stack.

This pass isolated the chat transcript from computer-only state updates. A regression
test verifies that pointer, control and computer-status events cause no transcript layout
reads, while message and tool updates still render. Bot creation opens chat immediately;
computer startup runs in the background and the viewer opens only on request. The local computer image's streaming
endpoint was also rebuilt and passed all 13 opt-in provider conformance tests.

An offline fault-injection test also reproduced a dead capture worker after a JPEG
encoding exception. Encoding now uses the same bounded retry path as capture failures,
without caching a failed frame. Both recovery and last-viewer cleanup have regression
coverage. This is a separate defect from the transient reconnect observed in the native
app, which recovered; it is not evidence of the cause of that particular interruption.
Existing running computers receive this control-server change on a later image update
and restart, not through frontend hot reload.

### Implemented: paced changed-region frames

The primary viewer now uses an authenticated, same-origin frame endpoint. It requests
another update only after decoding and painting the previous one, and acknowledges that
exact revision. The server compares current pixels with that acknowledged base, returns
a small JPEG/PNG rectangle when appropriate, and sends no image bytes for an unchanged
screen. Unknown bases, resize and reconnect recover with a full frame. Older computer
images and providers without this capability retain the legacy stream fallback.

Capture width follows the pane's rendered size and pixel density, capped at 1440 px.
Accepted manual input wakes the viewer immediately; multiple wake requests coalesce
without concurrent frame fetches. Hidden viewers cancel their requests. Cached captures
are scoped to one screen, limited to three revisions and a conservative 12 MiB pixel
budget, and expire after ten seconds even when no more requests arrive. Pixels remain
in memory only. Session, ownership, local grants and input takeover checks are preserved;
viewing a frame never boots a machine or adds a provider status call per frame.

A controlled animated-window comparison on one temporary local VM measured:

| Transport | Image and frame-metadata rate | Observations |
| --- | --- | --- |
| Legacy full-screen stream | 3.66 Mbps | 57 frames over 4.391 seconds |
| Paced frame endpoint | 0.264 Mbps | 1 full frame, 47 patches, 43 unchanged responses over 4.175 seconds |

The new rate was 92.8% lower for this workload. Response latency was 15.8 ms median and
19.8 ms p95, with one request in flight. The test validated patch bases and dimensions,
then removed its VM. JPEG quality remained 80. This is a small local screen-transport
benchmark, not a model-speed or WAN guarantee; full-screen video can require full frames,
and request pacing trades maximum frame rate for freshness on high-latency links.

The updated local image was built and loaded for subsequent boots. The E2B template now
overlays only the five reviewed runtime files from this checkout onto the pinned base
image; a fresh temporary Cloud computer booted successfully and served the new endpoint.
The active Cloud computer was backed up and its desktop service upgraded with the user's
restart approval, retaining its filesystem and browser profiles. Its first frame returned
200 (17,375 image bytes at 960 px), followed by 204 with no image bytes. Reconnecting
viewers probe frame support again, so a service upgrade no longer leaves them on the
legacy transport until the pane closes.

Other existing computers still require their provider's image rollout and keep the
legacy fallback until then. Browser canvas verification also used synthetic pixels
generated by the real frame encoder and confirmed that applying a changed region
preserves the surrounding image. Model/tool round-trip optimization remains separate work.

## Conversation activity and screenshot follow-up

### Dot / Grok research and the next computer loop

Official documentation was checked on 8 October 2026. These sources establish product
behavior and integration patterns, not the private implementation or latency of either
product:

| Source | Documented behavior | Hush design consequence |
| --- | --- | --- |
| [Dot computers and apps](https://learn.chatgpt.com/docs/dots/computers-and-apps) | Persistent cloud environment; separate local access; opening the viewer does not take control; work can continue with the viewer closed. | Keep work independent of the viewer and preserve explicit takeover and local grants. |
| [Dot tasks and memory](https://learn.chatgpt.com/docs/dots/tasks-and-memory) | Background agents can work in parallel while the conversation continues. Activity and results can be inspected separately; run completion is not proof of task success. | Separate conversational delivery, task activity and outcome verification. Parallelize independent work, never competing input on one desktop. |
| [Grok computer guide](https://docs.x.ai/grok-bot/computer-and-apps) | Account-wide persistent computer state, separate bot screens, one computer task per screen, and connectors preferred when available. | Preserve Hush's existing isolation boundaries. Prefer structured tools for supported tasks and reserve visual interaction for the UI-dependent parts. |
| [OpenAI computer-use guide](https://developers.openai.com/api/docs/guides/tools-computer-use) | Persistent runtimes, short action groups, and an observation returned after the actions. Code execution can combine operations within one call. | Return an action's verification frame in the same tool result instead of making the model ask for it in another turn. Keep actions interruptible. |
| [OpenAI browser activity model](https://developers.openai.com/api/docs/guides/agents-api/tools/computer-use#follow-browser-activity) | Tool activity has its own title, status and optional screenshot, separate from the final answer. | Render compact real activity outside message bubbles; deliver the finished reply as one message. |

The target experience is a message, an immediate local receipt, a quiet animated activity
line, and a complete reply. The activity changes only when actual execution state changes.
No token-by-token prose, invented thought process, permanent spinner, or tool checklist
belongs inside the reply bubble. Opening activity is optional. Stop and takeover remain
available while work runs. Requested screenshots are attachments; a viewer is not required.

The execution path should remain provider-neutral and self-hostable:

```mermaid
flowchart LR
  Request[Message] --> Run[Start run]
  Run --> Choose[Choose existing tool]
  Choose --> Structured[Structured app or file action]
  Choose --> Desktop[Short desktop action group]
  Desktop --> Observe[Fresh screen in same result]
  Structured --> Verify[Verify requested outcome]
  Observe --> Verify
  Verify -->|More work| Choose
  Verify -->|Done| Reply[Complete message and attachments]
  Run -. actual status .-> Activity[Activity outside bubbles]
  Desktop -. outcome .-> Activity
```

There are three distinct latency budgets. Model/tool turns determine how quickly a task
finishes. Capture, encoding and network transport determine how fresh the computer viewer
feels. React work and layout determine whether chat remains responsive. Improving one
does not establish that the others are solved.

The code review identified avoidable work: a separate model turn between input and its
verification screenshot, unbounded file-list output, token-driven transcript work that the
messenger design does not need, and dual PNG/JPEG encoding of large dirty regions. It also
identified a transport limit: the current pull viewer waits for fetch, decode and paint
before requesting another frame. Even a free encoder cannot sustain 30 fps over a 100 ms
round-trip with that design. The earlier local bandwidth result does not establish WAN
smoothness.

Targeted changes and measurements:

| Change | Evidence and practical limit |
| --- | --- |
| Action plus observation | One tool result now contains the action result and fresh verification pixels. This removes one model decision round trip; no end-to-end speed multiplier is claimed. Failed actions do not announce success, and takeover/cancellation is checked before and after capture. |
| Complete-message delivery | (2026-10-14 note: this described an earlier iteration; the Solid rewrite later fanned out `block.delta` frames every 50 ms, and whole-message delivery returned with [the Muse study](muse-study.md).) The API consumes the model stream but emits no text-progress events. A repository-write spy confirms that those fragments are never written, rather than merely hidden or later pruned. Tool activity and final messages still replay on reconnect. |
| Bounded rendering | A 480-message fixture plus 25 legacy text deltas causes zero Markdown renders, receipt recomputation or transcript layout reads/writes. Delivery of the final message renders its content once and preserves old message DOM. |
| Bounded directory output | A 10,000-entry synthetic directory shrinks from 270,000 to 7,983 characters, with valid JSON reporting total and omitted entries. This limits model context growth without claiming the omitted names were inspected. |
| Local status polling | Requests no longer overlap or continue while the document or computer context is inactive. Initial grant refresh waits for the selected bot snapshot; late responses from a previous bot are ignored. Offline tests cover these races and hide/show behavior. |
| Single codec for large patches | PNG is considered only below 16,384 pixels. A public 600×400 changed-region fixture took 20.99 ms for dual-codec selection versus 0.33 ms for JPEG, with identical selected bytes. The full local delta path measured 24.85 → 3.64 ms; a 22×17 patch retained its 85-byte PNG. These are Mac/Pillow measurements with a fixed screenshot, excluding X11 capture, network and database. Existing computers require the updated control runtime. |

The encoder optimization trades some bandwidth for predictable CPU time: a large flat or
text-heavy patch can produce a smaller PNG than JPEG. JPEG quality remains 80, matching
the existing full-frame path. This latest encoder change has not been deployed to the
current Cloud desktop. New templates include it when built; an existing desktop needs a
controlled runtime rollout. Restarting that desktop closes its current windows, so no
additional restart was performed during this follow-up.

The executor's optional text-progress mode remains available for other consumers with
its bounded timer, but the messaging app explicitly disables it. No extra production
telemetry was introduced for these measurements. Automatic post-action screenshots are
model observations, not automatic chat attachments; explicit screenshot sharing retains
its existing separate path.

After the targeted fixes, the next measured transport experiment should use persistent
binary delivery end to end, from the control runtime through the API to the viewer.
A browser WebSocket layered over the same remote polling loop would retain its bottleneck.
Use at most two or three unacknowledged frames plus a byte budget, acknowledge after draw,
and keep only the newest unsent capture. Already-sent delta frames must retain their
ordered dependencies; rebase with a full frame after a revision mismatch, resize or
reconnect. Shared per-screen capture avoids duplicate work for multiple viewers.

Browser [WebSocket has no built-in backpressure](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket).
Application credits, acknowledgement timeouts and bounded write buffers are therefore
required. Avoid generic compression of already compressed PNG/JPEG payloads. Preserve
session, ownership, grant and revocation checks before releasing pixels; close revoked
streams and retain the existing input lease. Do not remove authorization reads merely to
improve a timing result. This transport experiment is a proposal, not implemented work.
Do not show stale cached screenshots as fresh observations or skip outcome verification.

Validate that experiment against the current pull path on static text, typing, scrolling,
and dragging, under simulated 20/100/200 ms round trips and constrained bandwidth. Measure
input-to-visible-frame p50/p95, capture/encode time, bytes, CPU, pending-frame count,
slow-decoder behavior, two simultaneous viewers, reconnect recovery and revocation.
For agent execution, measure model turns, tool calls,
first activity, verified completion and failure recovery separately. Fixtures must be
public or synthetic; timing collection belongs in opt-in local tests, not production
telemetry. There is no defensible claim that Hush is faster than either product without
a comparable task, machine state, network and model.

On 8 October 2026, a native computer-use follow-up sent three small requests to an
existing Grok bot: inspect its current desktop, report basic machine availability, and
open a public example page before returning a screenshot. These were functional probes,
not a controlled latency comparison. No account integrations or credentials were used.

In this session, Grok showed a moving bot icon and a softly shimmering status label
after sending. One observed request changed from “Working on it” to “Clicking around”
before returning a screenshot reply after roughly seven seconds. This is a single
observed response time, not a controlled performance benchmark.
The longer browser task also posted brief, separate progress messages before its final
answer. Raw tool arguments, terminal output and hidden reasoning were not exposed in
the observed transcript. Requested screenshots appeared as actual image attachments,
with a click-to-expand media preview and a download action. The computer panel remained
optional: a screenshot answer did not require opening the remote-control viewer.

The Hush source audit found specific issues to address: tool completion events were
discarded; the final tool could look active until the whole reply finished; failed calls
could receive success marks; and a durable reply briefly coexisted with an empty working
bubble. Model-step prose gained paragraph separators only at finalization. Buffered text
had a time threshold but no timer, so a short trailing delta could wait through a model
pause. Screenshots reached the model but had no first-party attachment path to the chat.
These are separate from remote-screen frame transport and provider inference latency.

Hush now records a stable opaque ID, outcome and elapsed time for each tool call.
The current activity stays compact and its history can be expanded; failures and stopped
calls retain their actual state. Legacy records without outcomes stay neutral. A stored
reply replaces the activity indicator without an extra working bubble. Completed messages are
memoized independently, and delivery receipts are derived in one linear pass when the
durable conversation changes, rather than rescanning it on every streamed fragment.

Hush's current loader is a four-dot rotating and breathing mark with a shimmering
“Thinking” or actual present-tense activity label. It uses CSS animation without
JavaScript loader timers and removes the redundant “bot is working” sentence. A complete
response appears once in a compact 14px/21px bubble with 8px/12px padding and the selected
semantic accent. Optional recorded activity sits outside the bubble, closed by default,
without the old step-count/checkmark presentation.

The model adapter preserves paragraph boundaries while consuming the provider stream.
Hush's API disables text-progress publication, so no text fragments are rendered or stored
as progress (2026-10-14: true again since [the Muse study](muse-study.md); in between, the
Solid rewrite streamed deltas). Other executor consumers may retain the immediate first flush and 50 ms
coalesced trailing timer; those writes are drained before finalization and cancelled on
stop. Cancellation still saves one interrupted reply with the correct stopped status.
No artificial reasoning or raw tool arguments/results are exposed.

The bot is instructed to set observation sharing only when its owner explicitly asks
to see the screen. This intent rule is instruction-gated: the server accepts the model's
`share: true` request and does not independently verify the owner's intent. A mistaken
model call can therefore retain an unrequested capture in that owner's private chat.
The same captured pixels go to the model and to a first-party chat attachment, with an
expandable preview. Routine observations remain model-only. Chat records contain opaque
image references; bytes are served through authenticated ownership checks and never as
remote Markdown images. The self-hosted store keeps at most twenty screenshots / 40 MiB
per bot, with a 2 MiB per-image cap. Evicted images show an unavailable state. Captures
that finish after takeover or cancellation are discarded, including a takeover during
the save. Screenshots do not cause the computer viewer to open.
The model adapter also disables SDK error and warning logging, whose provider payloads
can include prompts, tool results or encoded screenshot bytes.

## Observed feature map

| Area | Grok Bot interface | Inspection depth | Hush position after this pass |
| --- | --- | --- | --- |
| Workspace | Bot list, transcript, optional resizable details pane | Opened | Resizable sidebar, permanent Hush assistant, activity worklist, chat and split/expanded computer |
| Navigation | Search and new chat at the top; account and Connect apps below | Opened | Persistent workspace rail and command palette with Cmd/Ctrl+K |
| Global search | Bots and actions together; settings, themes, integrations, updates | Opened | Local bot name/description search plus Home, Spaces, Teams, Settings, New bot and selected bot tools |
| Bot organization | Pin, new section, mark unread, rename, copy conversation ID, hide, delete | Context menu opened | Local pinning, copy conversation ID, manual computer opening, unread counts, per-bot drafts and activity worklist; custom sections/archive remain gaps |
| New chat | Recipient picker, new bot, group chat, existing bots | Opened including group recipient picker | Bot creation; multi-bot group conversations remain a gap |
| Bot identity | Name, label, colored geometric avatars, Generate, Upload, Reset | Identity picker opened | Four local characters with explicit identity and computer type; generated/uploaded avatars remain a gap |
| Conversation | Time dividers, bubbles, preview snippets, inline multiple-choice questions and freeform answer | Opened | Complete-message bubbles, separate activity, screenshot attachments, receipts, copy actions, return to latest; interactive question cards remain a gap |
| Composer | Attach files, Teach a task, voice input, voice chat | Menus opened; voice buttons observed | Compact expanding text composer with inline Send/Stop, Enter/send, Shift+Enter, IME handling, drafts and adjacent suggestion chips; attachments/voice remain gaps |
| Bot details | Details, Library, Computer tabs | All opened | Chat options, a header Skills action, sidebar Schedule, computer and shared Spaces |
| Routines | Details describes recurring tasks created through conversation | Empty state inspected | Explicit schedule creation, pause/resume and run visibility already exist |
| Library | Pages, files and apps created by a bot | Empty state inspected | Shared Spaces with pages, search and templates; generated file/app artifact library remains a gap |
| Computer | Embedded remote desktop, preview, expanded view, exit fullscreen; bottom app dock | Opened | Provider-neutral computer panel, split/expanded layout, control handoff, local grant and boot/status states already exist |
| Teach a task | Expanded computer with recording explanation, Start recording and Dismiss | Setup opened; recording not started | Reusable skills exist; recording-to-skill workflow remains a gap |
| Sharing | Create a copy / Share a template link | Menu opened only | Team invitations and shared Spaces exist; bot template publishing remains a gap |
| Integrations | Search apps and skills; installed plugins; bot templates; categorized catalog | Catalog opened | Provider-neutral skills and six browser app destinations with explicit owner sign-in; no equivalent OAuth/plugin marketplace |
| Integration categories | Password managers, productivity, communication, design, code, data, sales, finance, research, support and team plugins | Catalog visible | Future adapters must be optional, explicitly configured and independently testable offline |
| Appearance | System/light/dark theme, accent, language, spelling | Settings opened | System/light/dark and device-local Violet, Blue, Bronze, Rose, Neutral or Monochrome; semantic colors, local type and reduced motion |
| System | Microphone selection and hardware acceleration | Settings opened | No microphone or hardware acceleration preference UI |
| Automation permissions | Timezone, auto-review, natural-language rules and hardware security-key approval | Settings opened | Explicit computer control/grants; equivalent rules engine not established by this audit |
| Local computer | Device label, local execution policy, route traffic through local computer | Settings opened | Existing device label and scoped grant UI; real local host adapter availability remains a separate requirement |
| Account | Account switch/add, sign out, usage, mobile link and support | Menu opened; billing not exercised | Anonymous account number, automatic workspace preparation, compact plan then bot/computer setup and on-demand pricing; no PII onboarding |
| Updates | Stable track, automatic updates, version/check, remote computer update/reset | Settings opened only | No production updater UI established; delivery infrastructure remains separate work |

## What gives Grok its character

The primary surface resembles a messenger. Circular search/new-chat controls and the
bottom composer are easy to scan. The selected bot supplies a small amount of color; the
rest of the window stays neutral. Avatars carry personality without long explanatory copy.
Details remain adjacent to the conversation, and the computer can expand without losing
the bot context.

Several tradeoffs are visible. The narrow center column becomes cramped with details open.
Some important actions are behind icon menus. Empty Library and Routines views provide
little immediate work to do. The observed interface displayed a connection indicator at
times, so the inspection does not support an unconditional claim of responsiveness.

## Hush design concept

Hush is a calm workspace for private work. Onsell Clarity v2 supplies the compact typography,
spacing and component foundation. Hush's refined semantic palette lives in
`apps/web/src/tokens.css`, with compatibility aliases for existing components. Ivory and
white light surfaces, graphite dark surfaces, fine borders and restrained accent selection
establish hierarchy. Monochrome is the default; Settings → Appearance → Accent color also offers
Violet, Blue, Bronze, Rose and Neutral. The optional accents keep the ivory/graphite foundation;
Monochrome uses neutral black/charcoal with a white accent in dark mode and white/gray with
a black accent in light mode. Its stored value is `mono`. The choice applies in light and dark and is saved
on this device independently of theme and account. Only the accent name is persisted;
blocked storage keeps the choice usable for the session. Success uses muted blue, warning
amber and danger rose. Profiles, statuses and product surfaces use no green or dark green;
illustration accents use blue and lilac.
Local Inter serves conversation prose, Geist Mono serves compact controls and account numbers,
and Instrument Sans serves headings. Fonts and their OFL licenses ship with the app.
The web and Electron surfaces use the same components.

The rail holds workspace destinations; the sidebar holds conversations, New bot, Schedule
and Spaces with matching interface type. Schedule acts on the selected bot; Spaces opens
the shared workspace library. Skills sits in the selected bot's header. Clicking a bot
returns to its chat. A command palette reaches these destinations.
Hush is a permanent workspace-assistant entry above the user's bot groups. Its dedicated
conversation persists, with the ordinary bot ownership and capability boundaries.
The dashboard puts the actual workspace name above flat work rows and activity filters,
without an internal header. Running and blocked work remains actionable. The computer
remains an adjacent surface with explicit control ownership. A single titlebar computer
icon exposes its real status accessibly, replacing the top Chat/Computer pills. The bot
header keeps plain identity, Skills without a count badge and a right-aligned three-dot Chat options menu.
Its compact action rows retain truthful connection states; recent activity starts collapsed.

Hush adds its own messenger character to the Onsell foundation: circular bot portraits,
name/time/preview rows, full-width dividers and the restored local doodle chat background.
The wallpaper is static, decorative SVG; it makes no network request. The 720px transcript
keeps compact accent-tinted assistant bubbles, explicit copy actions and stable scrolling. Doodles continue
behind the transparent composer dock. Empty chats show only suggestion chips directly above
the compact composer, without a central portrait, name, description or heading.

Onboarding uses a borderless, unelevated setup surface with simple brand and theme chrome;
there is no numbered steps header. `New account` reveals the account number once. After
the user saves it, Hush automatically prepares `My workspace`. A compact plan/term screen
shows the full selected total; Continue only opens the bot screen, without billing or
creation. That screen shows a name initially set to `My bot` and three visible native
computer choices, with availability and selected trade-offs. Change plan preserves bot
details. The final explicit action confirms coverage, creates the bot and immediately
opens chat with its computer viewer closed. The API requests auto-start; setup never waits for
computer status or startup. There is no numbered tracker; short windows retain
scroll access instead of clipping controls.
Existing active coverage is reused; selection alone starts no subscription. The shared
catalog supplies all displayed prices and term totals, and no auto-renewal stays explicit.
The computer sidebar shows real startup progress and recovery beside chat; opening chat does not establish that a model
or computer provider is connected. Explicit `Set up later` opens the Local container Hush
assistant for exploration with its computer sidebar closed, without billing, computer
startup or a model run. A nearby line
explains that a subscription is required to send messages and start computers. All bots,
including Hush and Local container bots, require active coverage for those actions and schedules.
Later, `New bot` is one form with name and character up front and description/computer
under `More options`. On-demand Pricing reuses the compact plan rows with an explicit
subscribe, switch or extend action, current access expiry and optional details.
Launch prices are $19/$49/$149 USD monthly for Restricted/Classified/Top Secret, or
$190/$490/$1,490 for a full year. Yearly pricing uses ten monthly prices, about 16.7% below
twelve monthly purchases. These are launch positioning choices, not validated margins or
unlimited-compute promises. As pricing context checked on 7 October 2026, the official
[Grok pricing page](https://x.ai/pricing) lists $30/month SuperGrok and $100/month SuperGrok
Plus, while [Manus membership pricing](https://help.manus.im/en/articles/11711111-what-is-the-current-membership-pricing-for-manus)
lists Pro starting at $20/month and $40/month. Different allowances prevent a direct value
or performance conclusion. Hush's default self-host billing is a local simulator: it records
an explicitly selected subscription but takes no payment. Production payment collection
and sustainable provider costs still need separate validation.

Settings separates Appearance, Account and Subscription
into compact categories, with miniature workspace previews for theme selection. Teams uses
an open canvas with a small native team selector, one owner invite action, flat member and
invitation rows, and inline settings. Spaces is one open canvas with a native Space picker,
visible search and templates in a disclosure, without an internal topbar or rail. Skills distinguishes
installed rows from a searchable local library. These views share the neutral foundation,
selected accent, fine dividers and compact controls.

Motion should acknowledge input rather than decorate idle screens. Short hover/focus
transitions, a brief palette entrance, and reduced-motion support are sufficient. Streaming
must preserve reading position. Actions need visible success and failure states.

### Onsell mapping

Read-only source inspection used Onsell's desktop token/font styles, app layout and Ask
components. The later Hush palette refinement retains the same 12/18px caption, 14/20px UI
and 15/24px body scale; 10/12/16/20px control, small, card and panel radii; and 720px
conversation reading width.
The shell has a 52px rail, 44px titlebar and one 56px chat header for plain identity, Skills
and Chat options. A single computer icon lives in the titlebar; Schedule and Spaces sit below
New bot in the sidebar, with matching font treatment. There are no conversation-header tabs. The chat
and computer share a gently rounded content pane with an 8px end/bottom gutter on desktop.
Sidebar rows use quiet rounded selection, visible keyboard focus and muted dividers.
The icon rail shares the titlebar's shade; the bot list has its own inset surface without
a rail divider. The titlebar divider before its folder tracks the chat edge.
The sidebar has no brand heading or separate `Find a bot` field; command search is the
single search entry. The full mapping is in [the design document](../DESIGN.md).

## Implemented in this pass

- Onsell typography and spacing with Hush's ivory/graphite surfaces, restrained accent
  selection, blue success states and compact chrome across desktop and web. Fonts remain local.
- An Accent color picker under Settings → Appearance with Violet, Blue, Bronze, Rose,
  Neutral and Monochrome choices. Monochrome is the default; each choice works in light and dark and persists
  only on the device, with no account update or network request.
- Borderless onboarding with once-only account-number backup, automatic workspace
  preparation and compact plan/term then bot/computer screens. Continue does not charge;
  the final action explicitly subscribes and opens chat as soon as the bot is saved.
  Actual computer startup and recoverable failures remain in its sidebar. Explicit `Set up later` opens Hush without
  billing or computer startup; account-number privacy is unchanged.
- Single-form bot creation with advanced choices under `More options`, plus a shared
  native-radio plan picker for quick setup and on-demand Pricing. Known prices, full term
  totals and paid-access requirements stay visible; subscription requires an explicit
  action and has no auto-renewal. Local billing remains a no-payment simulator.
- Settings categories for Appearance, Account and Subscription, with miniature theme
  previews and native radio controls. Teams replaces its inner header and directory with
  an inline selector and open canvas for anonymous members, owner-only invitations and
  secondary settings; invite privacy and confirmation
  behavior are preserved.
- An open Spaces canvas with a native space selector, persistent search, compact list/grid views and template
  disclosure. Skills presents installed capabilities as rows and a searchable local
  catalog; its conversation-header entry carries no count badge.
- A compact composer with a 52px minimum field, inline 40px Send/Stop and a one-line input
  growing to 140px. Suggestions sit directly above it in empty chats; status appears below
  only when needed, and the keyboard hint stays available to assistive technology.
- Keyboard command palette with local search, arrow navigation, Enter, Escape, modal focus
  containment and restoration. No search queries leave the device.
- An open workspace dashboard headed by the actual workspace name, with real All bots,
  Working and Needs attention filters, flat work rows, explicit model state, and truthful
  loading/unavailable states.
- A permanent Hush workspace entry backed by a dedicated persistent bot, created by
  explicit `Set up later` or the first opening of its entry. It reuses normal chat,
  schedules, enabled skills and shared-page tools. Provisioning
  starts no model run or computer. It adds no cross-bot delegation or access to other bots'
  conversation history.
- Messenger-style bot rows with full-width dividers and a restored local doodle background
  continuous behind the composer dock, with accessible controls and restrained selection.
- Copy message/response actions with success and failure feedback; copying is explicit and
  excludes tool activity. A Latest control appears when the reader leaves the bottom.
- Local bot pinning, storing only opaque bot IDs, and a compact right-anchored Chat options
  menu with collapsed recent activity and progressive placement of unavailable call/Slack controls.
- Consistent readable secondary text in Spaces, schedules, skills, settings and teams.

These are interface and interaction changes. The Grok inspection opened the surfaces
listed above but did not exercise their external services. Hush's automated checks cover
local behavior; they do not establish production voice, integrations, provider latency or
relative model quality.

## Remaining work before claiming broad superiority

1. **Finish connected workflows.** Attachments and generated artifacts need size/type limits,
   local storage ownership, lifecycle handling and explicit user actions. Deliver a useful
   local artifact library before adding a catalog of integrations.
2. **Add optional voice.** Use provider-neutral input/output interfaces with an offline
   implementation, explicit microphone permission, interruption, and visible capture state.
3. **Complete trustworthy computer work.** Validate real provider streaming, takeover,
   reconnect, cancellation, sleep/resume and local host execution end to end. Recording to
   skills needs explicit capture scope, review, redaction and deletion controls.
4. **Organize larger workloads.** Add archival/custom sections and multi-bot conversation
   only with defined ownership, delivery and cancellation semantics.
5. **Ship a dependable desktop.** Signed distribution, updates, crash recovery and optional
   local diagnostics need separate implementation; no telemetry is required.
6. **Measure the result.** Compare navigation task completion, keyboard-only completion,
   narrow-window readability, scroll stability and resource use with reproducible local
   scenarios. Do not equate cosmetic similarity with speed or model quality.

None of these should introduce PII onboarding, credential logging, analytics, required
hosted vendors, or third-party calls in the core product.
