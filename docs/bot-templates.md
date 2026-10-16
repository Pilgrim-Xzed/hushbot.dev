# Bot templates and marketing review

The first-party catalog is pure metadata in `packages/contracts/src/bot-templates.ts`.
`bots.create` accepts `templateId: "cmo"` and an optional `clientNonce`. Keep that nonce
stable while retrying one creation; use a new nonce for a different bot. Its owner-scoped
hash determines the bot ID, so a lost response or process restart does not create another
bot. Ordinary bot creation remains unchanged.

A template names its skills (`skillIds`) and its Space pages (`pages`). A CMO starts with
`product_marketing`, the orchestrator, plus eleven channel skills: `seo`, `geo`, `reddit`,
`hacker_news`, `x`, `linkedin`, `articles`, `site_fixes`, `ugc_video`, `influencer` and `social_growth`.
They are enabled without starter kits because the template owns the Space. The Space has
a fixed structure: four sections, each a top-level page whose body is its one-line purpose,
holding fourteen fixed pages in this order:

| Section | Purpose | Fixed pages |
|---|---|---|
| **Strategy** | Who it’s for, how it sounds, and the plan. | Product brief, Voice, Campaign, Competitors |
| **Channels** | Where it shows up, and the rules there. | Search, AI visibility, Communities, Social, Creators |
| **Content** | Articles, video plans and site fixes. | Media, Fixes |
| **Measure** | What happened, and what to try next. | Results, Site snapshot, Experiments |

Every page body opens with a one-line purpose and keeps stable H2 headings that skills,
slots and jobs rely on (`CMO_CHANGED_HEADING`, `CMO_PROPOSALS_HEADING`): the Product brief's
`## Summary`, Voice's `## Learned from your edits` and `## Never say`, Site snapshot's
`## Changed since last run` and `## Pages`, Experiments' `## Running` and `## Done`, and on
each skill page `## Changed since last run`, `## Instructions` and `## Proposals`. The browser
slots write their state under headings of their own: Campaign's `## Checkpoint` (where the
run stopped), `## Next` (threads and comments to revisit, with links and dates) and
`## Blocked` (platforms signed out or behind a human check, dated, cleared when the owner
signs in again); Communities' `## Watchlist`, `## Rules`, `## Cooldowns` and `## Discord`
(the server, the channels the bot may post in, the announcements and welcome channels and
the moderation scope, none until the owner writes it); Social's `## Channels`,
`## Next actions` and `## Learned` (what got replies and what did not, dated). A Space made
by an earlier kit keeps its bodies; `CMO_PRIOR_KIT_BODIES` lists every body a kit once
wrote, so an untouched older page still reads as the template. No schedules exist until the
owner’s Autopilot setup saves its initial plan, the owner confirms recurring work, or the
owner explicitly enables SEO autopilot.

Code finds sections and fixed pages by **role**, never by title: a fixed page's id is
`sha256(["hush-template-page", spaceId, slot])` with its slot in `CMO_ROLES`
(`packages/contracts/src/cmo-space.ts`, append-only), and a section's is
`sha256(["hush-cmo-section", spaceId, key])` (`packages/core/src/cmo-structure.ts`). The ids
are not scoped by template, so a second template needs its own namespace before it ships.
The wire's `PageSummary.role` carries the key on these pages only; it is derived from the id
on every read and never stored. Their titles and places are fixed and they cannot be
deleted; their bodies stay editable. The owner's API refuses a rename, move or delete of one
with `BAD_REQUEST` and no message, refuses deleting a ready CMO's Space with `FORBIDDEN`, and
lands an owner's move after a list's fixed pages (after the sections at the top).

Older Spaces upgrade themselves. `ensureCmoStructure` (`packages/core/src/cmo-space.ts`)
runs before `spaces.list`, `pages.all` and `pages.list` answer, and whenever a tool finds a
fixed page missing: under the workspace's spaces lock it creates missing sections and fixed
pages (dated as the Space), nests the fixed pages in table order, files root `Articles/` and
`Video/` pages (and root pages a `cms`, `site` or `video` row is bound to) at the end of
Media when they fit, lifts a page past the depth limit, and restores canonical titles. Moves
and title restores keep each page's revision, body, editor and time. It is idempotent, gives
up quietly on a lost compare-and-set (the next check retries), announces the Space id alone,
and rechecks a Space at most every ten minutes per process. Jobs that rewrite a section read
the page afresh before writing, so a move made meanwhile stays.

The bot cannot scatter the Space. In a product Space, `page_write` creates a page only
inside a fixed page that holds pages: `under` names one (`media`, `campaign`, `social`,
`communities`, `search`, `geo`, `fixes`, `creators`, `competitors` or `experiments`), or a
`parentId` lies inside one. It refuses a top-level page, a write into a section and a new
title for a fixed page, and `under` outside a product Space. These rules hold for any bot
writing into a CMO Space. `propose_article` and `publish_draft` take only a page under
Media, and a publish card item that names a section or fixed page is stored unbound.

Bot fields `templateId`, `templateSpaceId`, and `templateSetup` preserve its identity and
workspace link. The workspace kit (sections first, then the fixed pages under them) and
`ready` status commit together. An optional setup failure returns the saved bot as
`pending`; `bots.retryTemplateSetup` resumes setup. A completed kit is never rebuilt over
edits or used to re-enable a removed skill. The owner cannot delete a ready CMO's Space; a
Space gone anyway leaves the link unavailable rather than silently adopting or creating
another product workspace.

The template form accepts an optional public product URL. **Create & research** saves the
bot with `introduce: false`, then sends the research request with a stable nonce derived
from the creation attempt. Explicit `introduce: false` suppresses the template's opening
question; omitting it preserves that question for other template clients. The URL is
conversation content, not a new bot/account field. Browsing uses an optional configured
computer; unavailable access falls back to owner-supplied content. Research requests are
saved even without a model; the run reports `No model connected.` and the URL remains in
chat after reload. Uncertain research sends retain the original payload and nonce
for retry without creating another bot. Start work remains available in an ongoing CMO
chat and fills only an empty composer.

The first CMO owner message may carry `setupIntent: "review" | "autopilot"`, alongside
the site or a description. Core stores a fixed instruction with the message and binds
retries to that same choice. This is setup intent, never a publishing grant; an obsolete
interrupted setup cannot restart after a newer owner message.

Autopilot creation delegates the initial brief, plan and recurring internal preparation.
Only the server-stored first owner message grants this setup scope. After successful writes
to the bound Product brief and Campaign pages in the current run, `present_marketing`
records `auto: { by: "autopilot", at, page: { spaceId, pageId, revision }, workMode? }`.
The initial plan activates the existing recurring slots and carries `workMode: "recurring"`.
These are saved receipts with an Open in Spaces action, no owner response or approval tray;
the model continues from brief to plan in one run. Failed or stale saves cannot activate
work. Setup authority ends after the initial saved or owner-confirmed plan, so later runs
cannot reset the owner’s schedule choices. An interrupted initial activation fills only
missing skills and schedules, preserving existing owner changes. Review mode and external-action permissions
are unchanged. The work indicator reads actual enabled schedules independently of
publishing grants; a global work pause still stops all recurring work.

CMO Space tools use the validated root bot's exact Space ID, including in task sessions.
They cannot search, read or write another product's pages. Updating a page requires the
revision returned by `page_read`; a stale write fails. This is a document-tool boundary:
the owner's computer, browser sessions and other optional integrations remain shared.

## Skills and slots

`product_marketing` conducts: it builds the brief, proposes the plan, reads results and
routes work to the channel skills. Each channel skill reads the Product brief's
`## Summary`, the Voice page and its own page before writing anything, proposes within its
channel's daily limit (enforced in code, below), and claims saved, sent or published only
after a tool confirmed it. The channel rules live in the playbooks
(`packages/contracts/src/skills-catalog.ts`): X proposes at most three posts a day, and a
body over 280 characters becomes a thread at paragraph breaks, at most six posts; LinkedIn
at most one post a day, 600 to 1,300 characters in the founder's voice, without hashtag
walls; Reddit at most two items a day and one per subreddit, each with the subreddit's
self-promotion rule quoted, keeps a six-hour cooldown, refuses accounts under 30 days or
100 karma, and a draft that names the product says so plainly ("I work on …"), while a
subreddit that bans AI-written posts or self-promotion gets talking points under
`## Proposals` for the owner's own words instead; Hacker News is a coach (readiness, the
best hour to post, the questions people will ask, under `## Proposals`) and never writes a
title, body or comment, since HN bans generated text; articles are written in full as a
child page under Media (`page_write` with `under: "media"`) and then proposed bound to that
page; SEO audits from the Site
snapshot into a fixes card with before and after; AI visibility reports structural
readiness only (llms.txt, FAQ schema, answerable headings), never an invented score; site
fixes describe the smallest diff for a pull request and never claim it merged; UGC video
stops at brief, script, shot list and captions and never presents a script as rendered
video; influencer work shortlists creators from public pages on the Creators page, and
outreach drafts need the owner's sender address and an opt-out line.

Feed social and mail items use their supported API or owner-handoff paths: a publish item on
`path: "browser"` is refused at tool input, a stored card that still says so becomes the
owner's handoff, and `item_get`/`item_update` refuse those channels. The owner posts them by
hand from the Feed, on their own device or on the bot's computer, where Hush opens the
composer and the owner presses Post; "I posted it" with the link is the receipt.
Separate owner-authorized browser tasks can post and reply using the signed-in account.
The computer has no site-based input prohibition. Browser activity does not create an
API receipt or bypass an existing Feed item's approval, stop decision or limits.

## Browser growth and community work

On a recurring plan, the owner can select **Publish and reply**. This sets
`executionMode: "publish_and_reply"` on the structured owner answer, not on the model's
plan. The immutable selected channel snapshot supplies the scope: X (or Twitter), LinkedIn,
Reddit, Threads, Instagram, Discord, Facebook, TikTok and YouTube (`CMO_BROWSER_CHANNELS`);
unknown or non-social selections grant nothing. Legacy answers, one-off plans and delegated
initial setup do not grant it. Until 2026-10-16 this document said the bot would never post
from its browser on social sites (the hands-off gate); PRs #46 and #49 reversed that and
this lane completes it. The X and LinkedIn Feed items keep their API and handoff paths and
autopilot mandates; nothing in the browser lane touches the Feed ledger.

Confirmation enables `social_growth` and adds **Growth** at 10:00 and **Follow-up** at
16:00, daily in the plan's time zone with the existing owner offset, each with a computer,
fresh context and high effort. The saved instruction names the platforms ("on these
channels only: x, threads."); `slotInstructionChannels`
(`packages/contracts/src/cmo-slots.ts`) reads them back and the journal refuses any other
platform, so the schedule's text is the authority, not the model's reading of it.
`priorBrowserSlotInstruction` is the earlier wording: a stored schedule that still carries
it is brought up to date when it next fires (`refreshedSlotFields`), and an owner's edit
stays.

`packages/contracts/src/social-platforms.ts` is the one registry: per platform its hosts
(the journal accepts no others), post length, hashtag habit and cadence (posts, replies,
reactions, follows at 0 until the owner raises it, the gap between posts; Reddit one
post or comment per subreddit a day, on the thread's full address; Discord 20 minutes between
messages addressed to one channel, while replies to people's messages are not spaced), the campaign's daily
total of 40 posts and replies across platforms (`BROWSER_DAILY_TOTAL`), and a mechanics
sheet of addresses and what reads native. The caps are ceilings, not targets. Discord runs on the owner's own user account, which Discord's terms do not allow to be automated; its caps are kept low (2 messages and 10 replies a day) and its sheet says so, and heavy stewardship belongs to a Discord bot account. Thread parts after the first are reserved as replies to the part before. A browser-slot
run's system prompt carries the `social_growth` playbook inlined and `socialSheet` for the
selected platforms (`packages/core/src/instructions.ts`, `browserExecution`) in place of
the Feed, SEO and chat-tone paragraphs. The digest appended to its message
(`packages/core/src/growth-digest.ts`, at most 2,400 characters) gives, per platform, what
went out since the last run and today against the caps, then Reconcile first, Follow up
links, Blocked (skip today), the page ids including the Browser copy page, the Checkpoint,
Campaign `## Next`, the Watchlist, the Discord scope when Discord is selected, and Social
`## Next actions`. Scheduled runs are told their step budget and the runtime says when six
steps remain (`STEP_BUDGET_NOTICE`).

The journal (`packages/core/src/browser-activity.ts`) is a bounded, hashed record in the
product Space: `browser_activity_list` (filters: platform, targetUrl, status, action,
since), `browser_activity_begin`, `browser_activity_block` and `browser_activity_record`.
`begin` reserves one action: it checks the scope, lints the copy (`lintBrowserCopy`:
length, hashtags, links, the Voice page's never-say phrases, no claim to be human,
Reddit's affiliation clause), applies the cadence (the day's caps, the gap since the last
post, the owner's quiet hours from the autopilot settings, one community a day, the
Discord channel gap, the daily total), refuses a post that opens like one from the last
week and a reply already said in another conversation, and writes the exact text of a
post, reply or comment to the code-owned **Browser copy** page under Social, which is then
the reservation's checkpoint (the Space tools do not rewrite it). A successful reservation
returns `sendAllowed: true`; a duplicate, reserved or uncertain action must be inspected,
never resubmitted. A reply's identity is its target; a Discord channel-level reply is its
words; a message link is one conversation. `block` marks a platform signed out, behind a
human check or restricted: the journal skips it until the owner's midnight, the next digest says so, and
the owner's sign-in lifts it (`unblockPlatform`, from `computer.finishSignIn`). `record`
writes the observed outcome; browser observations are not API receipts. The journal makes
no third-party calls and stores no handles or audience profiles.

The run follows up on its own posts, searches each platform for the buyer's problem,
replies, posts natively within the caps, stewards the owner's Discord server, and writes
its state back with `page_section_write` (one H2 section, with the page's revision):
Campaign `## Checkpoint`, `## Next` and `## Blocked`, Communities `## Watchlist` and
`## Discord`, Social `## Learned`. `computer_read` reads the browser's active tab as text
through the hush extension (not DevTools), opening an address first when asked, and
`computer_act` takes an `open` action; private messaging, settings and sign-in pages are
never read. A computer on the published v0.0.8 image answers those with a fixed
explanation, and screenshots still work. `hush-card` on the computer renders a text card
for an Instagram post.

In a browser slot `request_app` is not terminal: the request is shown once per app, the
platform is blocked for the day and the run continues with the others; the schedule parks
only when every platform it names waits on a sign-in. **Pause publishing** holds the
browser slots. A failed run writes `failed` on its schedule; a browser slot that meets an
older computer runtime writes `runtime_outdated`. The slots are independent of Feed
fullness and site-change digests, and do not authorize paid spend, unsolicited bulk
messaging or fabricated endorsements. Reconfirming with narrower channels replaces scope;
choosing review-only recurring work disables existing browser slots. Work pause and
changed or disabled schedules stop subsequent tool actions. `HUSH_COMPUTER_CLOUD=fake`
serves in-memory machines, so the slots run offline with the scripted model (the
`hush-dev-growth` launch entry). Runtime screenshot history keeps the latest two images
per computer surface while retaining text results. Memory mode still loses all data on
restart.

## Preparation schedules

Plan review explicitly chooses `workMode: "once" | "recurring"`; new clients default to
once. Once records the plan without creating or changing schedules. Recurring maps each selected channel id to a
skill (`channelSkill`: `twitter` → `x`, `hn` → `hacker_news`, `blog` → `articles`, and so
on; an unknown id maps to nothing), enables those skills on the bot, and upserts the five
template slots from `CMO_SLOTS` as schedules:

| Slot | Time | Days | Effort | Computer | Skills |
| --- | --- | --- | --- | --- | --- |
| Measure | 07:00 | every day | low | no | none: refreshes the Site snapshot and notes on Results what shipped and what is still live |
| Search | 07:30 | every day | medium | no | `seo`, `geo` |
| Communities | 08:00 | every day | medium | yes | `reddit`, `hacker_news` |
| Social | 08:30 | every day | medium | no | `x`, `linkedin` |
| Content | 09:00 | Tue, Thu, Sat | high | yes | `articles` |

Every slot starts fresh. Its time is pushed back by a stable 0–19 minutes derived from the
owner's opaque id (`slotMinuteOffset`), so one zone's owners do not all boot at once, in the
zone the answer carried (`marketingAnswer.timeZone`, IANA) or UTC. Measure is always
enabled; another slot is enabled when the plan selected one of its skills and disabled
otherwise, so deselecting a channel on a later plan disables its slot while the skill stays
enabled. The model never creates schedules; recurring confirmation does. An older decision
without `workMode` keeps its original recurring behavior so receipt retries stay valid. `ugc_video`,
`influencer` and `site_fixes` have no template slot. They run when asked in chat; enabling
SEO autopilot separately creates its dedicated repository task with `seo` and `site_fixes`.

A slot schedule carries `slot` (the UI shows a **CMO** badge and hides delete; the API
refuses to delete it). The owner may set `model` on any schedule, one of the system's
models, and **Run now** (`schedules.runNow`) claims and starts it at once, returning a null
`runId` while the bot is busy. A scheduled run cannot show marketing approval cards. Its instruction
(`slotInstruction`) has it read the Product brief's `## Summary` and Voice, then the digest
code appends to its message under **Since your last run** (`slotDigest`: at most 1,600
characters, never an item's title or body). The digest carries up to eight of the Site
snapshot's changes (the first to go when it runs long); a line for each enabled skill of
the slot (`X: due, up to 2 today.`, `X: not due, 3 proposed today.` or
`X: full, 3 wait for your owner; propose nothing.`, and under the owner's autopilot
`X: autopilot, 1 of 2 today, 1 queued; propose up to 1.`, `X: autopilot full, 2 queued;
propose nothing.` or `X: autopilot paused; proposals wait for your owner.`, then
`X: 3 wait for your owner (Sensitive, Check this).` for held proposals, chips only; a page skill such as Search or Hacker
News is due when the site snapshot job ran since the slot last did and found changes (by
its own `Checked` line, which the vitals job and the owner's edits leave alone), and on the
owner's Monday for a weekly look); what happened to the ledger since then
(`2 published · 1 removed · 1 skipped by your owner`); and how many proposals the owner
edited. When no skill is due and the site did not change, code completes the run with
`Nothing due. No model or computer used.`, zero steps and tokens, before any model call or
computer hold. A failed due-state read fails the run rather than guessing. Otherwise each due skill follows its routine and proposes into the
owner's Feed with the propose tools (below); it never presents a card and never writes
posts as page text. A slot schedule an older template version wrote (the earlier
instruction, or Social at `low`) is brought up to date when it fires or the owner runs it,
keeping the skills its instruction named; an owner's own instruction is never replaced.
Each run records its steps (tool calls and model turns) and tokens on the Run; the Feed
shows the bot's runs today against a cap of 40, which Phase 1 reports and does not enforce.

Under the owner's Feed autopilot, preparation instructions name the channels and limits
covered by the live API mandate. Separate browser work follows its owner-authorized
task or schedule; private sign-in alone creates no publishing authority. A scheduled
preparation run with a live mandate first re-gates held proposals, then builds its digest.
When a slot run stops for the owner
it records why on the schedule: `human_check` (a human check on its own computer) or
`needs_owner` (a refused `ask_owner`), shown as `Stopped: a human check` and
`Stopped: needs you on the computer`; a `needs_owner` never overwrites a `human_check` from
the same run.

## Native review cards

A chat client opts in with `marketingCards: true` on `chat.send`. The executor offers
`present_marketing` only on attended root runs with the enabled `product_marketing` skill.
Schedules, task sessions, clients without the flag, and bots without the skill use text.
Full chat clients also send their capability flags on `chat.get`, so interrupted owner
responses recovered on reload can continue with the same interactive controls.

The tool input is `{ intro, card, version? }`; version defaults to 1. The server supplies the
block ID. `packages/contracts/src/marketing.ts` owns the bounded schemas:

| `card.type` | Content | Owner action |
| --- | --- | --- |
| `brief` | Product, audience, promise, evidenced facts, voice, constraints, assumptions | Confirm or request changes |
| `plan` | Objective, up to eight channels with rationale and deliverables, success measure, budget | Choose channels and confirm, or request changes |
| `drafts` | Objective and up to three drafts of at most 2,000 characters each | Edit/select exact drafts and approve, or request changes |
| `results` | Period, supplied source, measured values/baselines, learning, next experiment | Select experiment or request changes |
| `publish` | Objective and one to five items: kind, channel, title, body of at most 4,000 characters, the community's rule, path (`handoff`, `browser` or `api`), optional source page and revision, schedule time and estimate | Edit/select exact items and authorize, or request changes |
| `fixes` | Objective and one to eight site fixes: URL, kind (title, meta, H1, canonical, schema, alt, link, other), before, after, why, path (`cms`, `pr` or `manual`) | Select fixes and apply, or request changes |

A publish card passes a deterministic lint in `packages/core` before it is shown. X is
checked post by post, as the thread its body becomes: each post at most 280 by X's own
weighting (an emoji counts two, a link 23), at most six posts. LinkedIn stays within 3,000
characters, Reddit within 10,000 with a title of at most 300, and Reddit copy that names the
product or the owner's site must say the owner works on it. Posts carry at most three
hashtags and two links (an article on the owner's own site links as it needs). No phrase
from Voice's `## Never say`, no vendor self-mention in body copy, no figure that the Product
brief's `## Supported claims and sources` does not back, and no two items with the same
body. A Hacker News item is refused outright. A failing card returns to the model with the
reasons; the model fixes it and presents again. The same review, the lint and then the
critic once per copy (`reviewPublishCopy`), reads what the propose tools propose.

One successful card, `ask`, or `request_app` call ends a reply. The executor refuses later
tool calls and suppresses trailing model prose. Snapshots persist in existing message
blocks and stream through the normal block events. `marketingText` provides model-history,
copy and voice fallbacks. No new provider or external call is required.

Chat shows compact document previews. Review opens beside the conversation when space
allows, or in a native modal on smaller windows. Draft and publish bodies can be edited in
the review pane, with channel navigation and explicit selection; a publish card shows its
full copy with per-item checkboxes and **Authorize N**, a fixes card its before → after
with **Apply N**. Working edits remain in memory for that conversation across closing,
reopening and view changes; they are not autosaved to Space pages. Historical snapshots
show immutable content, and interrupted submissions retain their exact attempted content
and nonce. Opening another conversation clears this local review state. Review closes when
the chat is hidden or the computer is opened.

## Decisions and retries

Submit `marketingAnswer` with the original block ID/version and a stable message nonce.
The server validates the latest unanswered card, action, selected IDs and exact edited
content. It creates the canonical owner message and response snapshot; model-supplied
responses are rejected. Preserve both payload and nonce after an uncertain send so the
server can recover interrupted writes without approving different content.
The durable owner message carries a server-created receipt; chat reload repairs a missing
card decision or queued run from that receipt. Superseded work and cancelled runs do not
restart. The UI shows a compact receipt while copying preserves the full reviewed content.
A saved response is the effects' completion marker: replaying an older completed plan
does not restore its schedules over newer choices. A missing response still heals effects
before recording the decision.

Revise, draft approval and experiment selection do not authorize publishing or spending.
Recurring plan confirmation sets preparation schedules; only an explicit owner
`executionMode: "publish_and_reply"` also authorizes the selected browser channels above.
Authorize and apply let
work leave by the path each card shows, and nothing more: they create ledger items (below),
not published posts, and nothing counts as published or changed until a receipt or check
confirms it. A changed draft needs a new card and review. Page revisions protect concurrent
edits, and an item bound to a page goes `stale` when that page's revision moves, but there
is no global campaign approval state machine that invalidates every card when a Space page
changes; the playbook requires renewed review when underlying facts or goals change. A
displayed card also does not prove that work was saved to a page or sent externally.

The bot learns the owner's voice from edits: when an approved drafts or authorized publish
response carries edits, or the owner edits a proposal in the Feed, one line per edited item
is appended to the Voice page under `## Learned from your edits`, with the date, the channel
and title and a short summary of what changed, never the original text. Every drafting
playbook reads Voice first, and the Feed reports the edit-free rate.

## Items: the work ledger

`packages/contracts/src/marketing-items.ts` defines a `MarketingItem`: one row per thing
the bot proposed, the owner authorized and a receipt later confirmed. Code measures, the
model decides. An item has a kind (`post`, `article`, `comment`, `fix`, `pr`, `video`,
`outreach`, `reply`), a channel (`x`, `linkedin`, `reddit`, `hacker_news`, `site`, `cms`,
`repo`, `video`, `mail`), a status, a path (`api`, `browser`, `handoff`), title and body,
the sha256 of the body, the card block that produced it, the Space page and revision it
came from, the community rule shown, up to ten liveness checks and ten metric samples, an
estimate and charged amount in cents, and a version for compare-and-set writes (a stale
version is a `CONFLICT`). Since autopilot: why a proposal waits for the owner (`needs`, a
code from `marketing-needs.ts`, sent only while it is proposed), when the owner stopped it
in Going out (`stoppedAt`) or took it down (`takenDownAt`), what its X posts cost in
millicents (`chargedMillicents`), and an X thread's reply ids after its first post
(`remoteParts`, at most five, X only). Since the Feed approvals: the standing grant it went out under
(`grantId`), when the owner approved it in the Feed (`approvedAt`), the sha256 of the body
as the bot proposed it (`proposedHash`, so an edit is measured without keeping the old
text) and, on Reddit only, the community (`r/<name>`) and the thread or comment it answers
(`inReplyTo`, Reddit's own id, never its text). Only `site` and `cms` items store a URL, a
page on the owner's own site; every other destination's URL is derived from
`(channel, remoteId)` by `marketingItemUrl`, so no third-party URL is stored (`x` and
`hacker_news` from a status or item id, `linkedin` from an activity URN, `reddit` from
`<post>/<comment>`, `repo` from `owner/name#123`; `video` and `mail` have none).

Items come from cards and, in scheduled runs, from the propose tools and from
`publish_draft`, which files an article page as a CMS draft under the owner's standing
grant ([connections](connections.md)) and names that grant. Authorizing a publish
card creates one item per selected entry, with the edits applied: path `handoff` starts as
`waiting` (the owner will post it), `browser` as `authorized` (the owner's own site or CMS
only, worked from the bot's browser; a social or mail item on that path becomes
`waiting`/`handoff`), and `api` as `authorized` at the owner's connected destination,
delivered by `publish.deliver` ([connections](connections.md)); a destination
that is gone makes it a handoff. Applying a fixes card creates one `fix` item per selected
fix on channel `site`, `waiting` by handoff, with the body
`<kind> on <url>: <before> → <after>` and the page's URL.

### Proposals

A scheduled run of the root CMO cannot show a marketing approval card, so it proposes into the owner's Feed.
`propose_post` (`channel`, `kind`, `title`, `body`, and optionally `community`, `rule`,
`inReplyTo`, `destinationId` and `scheduledFor`) takes X and LinkedIn posts and Reddit
posts or comments; it has no Hacker News channel. Reddit needs `community` and `rule`, and
a comment needs the thread it answers as Reddit's own id (`<post>` or `<post>/<comment>`; a
pasted thread link is read for it). `propose_article` (`pageId`, and optionally `title`,
`destinationId` and `scheduledFor`) takes a saved article page under the Space's Media and
binds the item to its revision. Both are offered only on a scheduled run of a root CMO: an
attended run shows a card instead, and a task session gets neither. Code enforces what the
playbooks say:

- **Where it waits.** An X or LinkedIn post with a connected account that carries the
  channel (the only one, or the one named), or an article with a connected CMS, waits
  `proposed` on the `api` path for the owner's one tap. Without one it waits `waiting` as a
  handoff. A Reddit item always waits as a handoff: the owner posts it. With more than one
  account and none named, the tool answers with the choices and records nothing.
- **Autopilot.** Under the owner's live mandate at its destination (an X post at the X
  account, an article at a CMS that can unpublish;
  [connections](connections.md#autopilot)), code decides, after every check below and in
  this order: sensitive copy (politics, religion, tragedy, health, finance, legal matters,
  prices and offers, a competitor's name) is held `sensitive`; copy without an explicit
  critic PASS this run, or like copy the critic flagged this run, is held `check`; the
  channel's first post is held `first_post` until the owner has posted one there; a paused
  bot or channel holds it `paused`; a full queue (the mandate's cap) refuses it; fees past
  the limit hold it `budget`; no time left before it would expire refuses it. Anything else is
  `scheduled` with the mandate's id as `grantId` at the first time that keeps its hold, the
  gap, the day's cap and quiet hours, and its delivery is queued for then. A held proposal
  is an ordinary proposal with its reason: the owner's Post sends it.
- **Daily limits**, on the owner's local day: X 3, LinkedIn 1, Reddit 2 with at most 1 per
  subreddit, articles 1 (under a live, unpaused mandate, its cap when that is higher),
  counting every proposal made that day whatever became of it but an outdated one; card
  items and grant drafts do not count. Every proposing run counts the day in the CMO slots'
  zone (`cmoTimeZone`), the one the autopilot gate counts in, even when one slot was moved
  to another zone; with no slots, in its own schedule's zone, else UTC. A reached limit answers
  `Today's limit for X is reached (3). Propose nothing more on X today.`
- **Full.** While 3 of a channel's proposals wait on the owner (1 for articles), `proposed`
  or `waiting` and not past their expiry, it takes no more:
  `X is full: 3 wait for your owner. Propose nothing more on X until they decide.`, or
  `An article already waits for your owner. Propose no more articles until they decide.`
  The digest's `full` line reads the same rule. While autopilot covers the channel the
  queue is the bound instead, so a run never stalls on held items.
- **Repeats.** The same body on the same local day finds its row (`Already proposed: <id>.`),
  as does an article page with an open proposal. A page that already went out, or is on its
  way (`authorized`, `scheduled`, `delivering`, `published`, `draft`, `failed` or `removed`),
  is not proposed again: `Already sent: item <id> is <status>.`
- **Duplicate guard.** A body too close to one of the bot's own items on the same channel
  from the last 30 days (its newest 100 there) is refused: a Jaccard overlap of 0.6 or more
  between the two bodies' sets of lowercased words answers
  `Too close to a post from <date>; say something new.` For an article, only `stale` rows,
  copy that never went out, are left out of the comparison; the page's own skipped or
  expired proposals count.
- **Time.** A `scheduledFor` must be ahead and within the proposal's own window, its expiry:
  three days for a post, seven for an article. Otherwise the tool answers
  `Pick a time within the next 3 days.` (or 7) and records nothing.
- **Review.** The copy passes the lint and the critic above before any row exists. For an
  article, the lint, the sensitive screen and the critic read the whole page, not the
  ledger's 4,000-character copy; the critic reads at most 20,000 characters
  (`CRITIC_ARTICLE_BODY_MAX_LENGTH`), so a longer article never goes out on its own and
  waits as `Check this`.
- **Origin.** Every row records `proposedHash`, the hash of the body as the bot wrote it.

The tools answer the model only: `Proposed <id>; it waits for your owner in the Feed.`,
`Ready for your owner to post: <id>.`, a reached limit or a full channel, or the reasons to
fix; under autopilot `Scheduled <id>; it goes out Tue 2:30 PM unless your owner stops it.`,
`Proposed <id>; it waits for your owner (First post).`,
`X is full: 2 queued to go out. Propose nothing more on X until they do.` or
`X has no open time before this would expire. Propose nothing more on X today.` Nothing
leaves Hush until the owner taps, or, under their autopilot, until its wait in Going out
ends.

Held proposals are re-gated by code, never by the owner: at the start of every scheduled run
of the root CMO, and when the owner resumes or allows, a proposal held `paused` or `budget`,
or `first_post` once the owner has posted on the channel, is scheduled when its mandate is
live and a time fits; `sensitive`, `check`, `stopped` and `missed` stay for the owner.

Statuses move only along these edges, enforced in `packages/core`:

| From | To |
| --- | --- |
| `proposed` | `waiting`, `authorized`, `scheduled` (autopilot), `skipped`, `expired`, `stale` |
| `waiting` | `published`, `skipped`, `expired`, `stale` |
| `authorized` | `delivering`, `published`, `failed`, `stale`, `skipped` |
| `scheduled` | `delivering`, `authorized` (Post now), `proposed` (stopped, paused or returned), `stale`, `failed` |
| `delivering` | `published`, `draft` (under a standing grant), `failed`, `stale` |
| `published` | `removed` |
| `failed` | `authorized` (retry; under a mandate the retry is the owner's approval, `approvedAt`), `skipped` |

When the page an item was taken from is saved at a newer revision, a `proposed` item
follows the page (its body, revision and hash become the page's, and so does its title when
it was the page's title, so a rename reaches the CMS; a save by the owner counts as their
edit), since the owner has agreed to no copy yet, unless the save left the page empty;
that one, and a `waiting` or `authorized` item, goes `stale`. A `scheduled` article follows
the owner's save and keeps its time; the bot's own save makes it `stale`. A post (a post, comment or
reply on X, LinkedIn or Reddit) `expire`s after three days in `proposed` or `waiting`,
anything else after seven.

Receipts are the owner's or a tool's, never the model's word. In the Feed, **Post** or
**Publish** (`items.approve`) is the owner's approval of a `proposed` api item: it becomes
`authorized` with `approvedAt`, and its delivery is queued (at `scheduledFor` when that is
ahead). Before that:

- **Expired.** A proposal past its expiry is marked `expired` and refused; the Measure
  slot's sweep may not have reached it yet.
- **Its page moved.** An article whose page was saved again since the proposal last
  followed it follows the page now, and approve answers `CONFLICT`: the Feed reloads, so
  the owner sees the new copy before a second tap sends it. One whose page is gone or was
  emptied is marked `stale` and refused.
- **Its account went.** When the account it names is no longer connected, or no longer
  carries the channel, the approval goes to the one connected account that does: after a
  reconnect, which makes a new connection, the proposal follows it. With none, or several
  to choose between, the item is handed to the owner instead (`waiting`, `handoff`) and the
  Feed says `X isn't connected. Post it yourself.` A failed read of the connections is an
  error, never a handoff.

**Edit** (`items.edit`) replaces the body of a `proposed` or `waiting` item no page backs
(an article is edited on its page), or of an autopilot item in Going out, which keeps its
time; it keeps the bot's original as `proposedHash`, and adds a
line to the Voice page, best effort: a failed Voice write never undoes the edit. It refuses
an empty body, an X body that would go out as more than six posts, a LinkedIn body over
3,000 characters, and a proposal past its expiry (marked `expired`); the same body again
changes nothing. Both take the version the owner saw: a stale one is a `CONFLICT`, an item
that cannot make the move a `BAD_REQUEST` with the fixed words "That item can't change that
way.", and no error repeats the item's body. **I posted it**
(`items.markPosted`) takes the destination URL, parses it into the channel's remote id
(`parseMarketingItemUrl`; a URL that is not the channel's is a `BAD_REQUEST` that never
echoes it; `site` and `cms` keep the URL) and moves `waiting` or `authorized` to
`published`, with `verifiedAt` unset until a check runs; **Not now** (`items.dismiss`)
moves `waiting` or `proposed` to `skipped`. In Going out, **Stop** (`items.stop`) sends an
autopilot item back to `proposed`, held `stopped` with `stoppedAt` and its time dropped (a
third Stop under one mandate in a week ends the mandate), and **Post now**
(`items.postNow`) authorizes it at once as the owner's approval (`approvedAt`). **Take
down** (`items.takeDown`) deletes a published X post or thread, or puts a live article back
to draft, and marks it `removed` with `takenDownAt`; a provider's refusal answers
`TAKE_DOWN_FAILED` with its reason code alone (`auth` or `provider`). All three take the
version the owner saw and refuse as Post and Edit do. The bot's own tools: `items_list` returns up to
twenty of its items as compact text and is offered on every CMO run, as is
`site_snapshot({ url })`, which queues the site snapshot job; `item_update` moves an
`authorized` or `delivering` browser item (never an api item: its receipt comes from the
provider) to `published`, `failed` or `skipped` with its remote id, and is offered only on
attended root runs and on scheduled runs with a computer, the cases where the bot publishes
to the owner's own site or CMS from its browser; social and mail items are refused.

## Feed

`feed.get` returns, for one bot:

- `needsYou`: what waits on the owner, newest first: proposals one tap sends (`proposed`),
  each with why it waits when autopilot held it (`needs`: First post, Sensitive, Check this,
  Over the fee limit, Autopilot paused, Missed its time, You stopped it; a code a client
  does not know shows no chip), and handoffs the owner posts (`waiting`), leaving out any
  past its expiry that the Measure slot has yet to mark;
- `goingOut`: api items `authorized`, `scheduled` (autopilot's queue) or `delivering`;
- `shipped`: `published`, `draft`, `removed` and `failed`, newest 50;
- `waiting`, exactly as before `needsYou` (waiting items and api items on their way), so a
  desktop built before the Feed approvals still lists its items;
- runs today against the cap of 40;
- the edit-free rate: the share of approvals, on cards and in the Feed, made without edits
  (a Feed approval counts as edited when its body differs from `proposedHash`), or null
  before any;
- `brand`: the product named on the newest brief card and the newest site the owner handed
  the bot, read from the chat for the previews and stored nowhere.

The new fields are optional on the wire, so an older API still parses; the web then falls
back to `waiting`. `items.list` returns up to 100 newest first, narrowed by status.

`autopilot.get` is the Autopilot card's one read: the bot's settings (quiet hours and the
slots' zone, the AI line, separate publishing and recurring-work pauses, a version for `autopilot.set`), a row per
channel whose skill is on (its state, destinations, live or recently ended mandate, today's
sends, the queue, fees used, and whether the first post still needs the owner), and the
slot runs of the last day that stopped for the owner (a human check, the owner needed on
the computer, or a plan to pick). Every owner action (`allow`, `set`, `pause`, `resume`,
`turnOff`) answers the same view ([connections](connections.md#autopilot)).

`autopilot.pause/resume` affect publishing by default (`settings.pausedAt`). Pass
`work: "all"` to change the independent persistent `settings.workPausedAt`. This stops
scheduled CMO runs and all six background job handlers; an active scheduled run stops at
its next tool boundary, so an external action already in flight may finish. Enabled flags
stay unchanged, paused occurrences advance without catch-up, and **Run now** returns no
run while work is paused. Resuming all work preserves a separate publishing pause and
previously disabled schedules; queued ledger work is recovered by the normal scan.

The CMO Space's Library reads the same `feed.get` for Needs you, Going out and Shipped, and
`marketingSpace.get` for the rest: post blocks kept on the Space's pages that no item took
up (dropped when an item has the same body, or the same channel and title; at most 50 a
page and 100 in all), article and video pages under Media that no item names (100), the
skipped, expired and outdated items (50), and the enabled slots' runs over the next 14 days
(120), with `runsBlocked: "needs_plan"` while a slot waits for a plan. A task session reads
its parent's Space; another owner's bot, or one that is not a ready CMO, is `NOT_FOUND`.
Neither read is gated by the plan.

The **Feed** tab beside a CMO's chat opens on a strip (Needs you · Shipped · Runs today ·
Edit-free) and a **Notify me** switch, then three sections:

- **Needs you** groups items by channel and shows each as its network's post: an X thread
  split the way X counts it, with a meter per post; a LinkedIn post with its fold; a Reddit
  item under its community with the rule; an article as a search result. The author is the
  product with the site's icon; no handle is stored. A proposal offers **Post**
  (`Post at 10:30 AM` when it carries a time, with the day when it is not today) or
  **Publish**, then **Edit** (**Edit page** for an article, which opens its Space page) and
  **Not now**, with a quiet line naming the destination and, on X, the fee. **Post** toasts
  `Sending.` and moves the item to Going out. **Edit** opens the text under the live
  preview; **Save** toasts `Saved.` A handoff
  (nothing connected, and every Reddit item) offers **Open X** (X's composer with the first
  post written in, the rest of a thread copied), **Open LinkedIn**, **Open r/<name>** or
  **Open thread** (each copying the text first: `Copied. Paste it there.`), then **Copy**,
  **I posted it** (a field for the post's link) and **Not now**. Empty, it reads
  `Nothing needs you.`
- **Going out**, shown while anything is on its way: `Goes out 10:30 AM` while its time is
  ahead, `Sending…` once it is due. An autopilot item shows as the real post with
  `Goes out 2:30 PM · in 1 h 40 m` and **Stop**, **Edit** and **Post now**.
- **Shipped**: the receipts (channel, title, published time, liveness ticks from the
  checks, the latest metrics and the derived link; a thread whose head went out but not the
  rest reads `Posted · thread incomplete`), **Take down** where the provider allows it,
  then **Standing grants**.

An action on a row that changed elsewhere reads `That changed elsewhere. Showing the
latest.` and the Feed reloads; a refused **Post** reloads it too. **Notify me** is this
device's: it asks the system for permission only when switched on, and reads
`Off in system settings` when refused. Then, when a CMO's run finishes while Hush is in the
background and more posts need the owner than at the last look, one notification (`Hush`,
`3 posts need you`: a count, never copy) goes out at most once a day, never 21:00–08:00 in
the owner's zone and never while Hush is focused; clicking it opens that bot's Feed.
Starter chips **Review today's queue** and **What shipped** open the same work in chat.

## Jobs

Durable jobs, defined in `packages/core` and run by the API or `apps/worker`, keep the
ledger honest without a vendor. Three of them read the public web; `publish.deliver`,
`analytics.pull` and `cwv.pull` are described in [connections](connections.md):

- `site.snapshot` fetches the product URL (at most 512 KiB), reads title, meta description,
  canonical, H1 and whether `robots.txt` and `llms.txt` exist, follows up to 50 same-origin
  URLs from the sitemap or links for the same fields, and rewrites the Site snapshot page:
  `## Changed since last run` (new, changed and removed pages against the previous snapshot,
  with a short reason) then `## Pages` (one line per URL: title, meta length, H1 count,
  canonical status and a versioned SHA-256 content fingerprint). The fingerprint covers
  at most 65,536 normalized text characters within the fetched HTML, ignoring scripts,
  styles, navigation, footers and explicitly hidden elements. Pricing or feature text
  can now produce a `content` change even with identical metadata; cosmetic markup changes
  do not. Raw page text is not persisted. An older metadata-only snapshot establishes its
  content baseline without claiming a change. This is not a rendered-browser or semantic
  diff: content beyond the bounds or supplied only by JavaScript can be missed, and it
  does not automatically rewrite confirmed product facts.
  The Measure slot asks for it through `site_snapshot`, and every snapshot
  first expires the bot's `proposed` and `waiting` items past their expiry (three days for
  posts, seven otherwise).
- `measure.item` fetches a published item's derived URL with a 10-second timeout and records
  a check (`live`, `removed` on 404/410 or a Reddit `[removed]`, else `unknown`) at 24 hours,
  7 days and 30 days after publication; a `proposed` or `waiting` item it is handed past
  its expiry is marked `expired` instead. An X post that went out under autopilot is read
  through the connection instead (its numbers, then whether it stands); a removal it finds
  that the owner did not take down pauses X.
- `hn.watch` reads a Hacker News item's points and comment count from the Algolia API on the
  same cadence and records them as metrics.

`site_snapshot` awaits enqueueing, not job completion. Measure can finish before fresh
snapshot and analytics data arrive; later slot digests read the currently stored snapshot
and its checked time, without a completion barrier.

Every fetch goes through `SafeFetch`, an interface in `packages/core` whose policy
(`url-policy.ts`: `isAllowedUrl`, `isPublicAddress`) is pure and tested and whose
implementation lives in `packages/adapters`: https or http only, ports 443 and 80 only,
hostnames resolved once and pinned, private, CGNAT, link-local, loopback and metadata ranges
refused, every redirect re-checked (at most five), and a byte cap. Tests use a fake and
never touch the network.

The search result and post previews show the owner's site icon, and the browser never asks
the site for it: the page loads `/site-icon/<botId>/<host>` from Hush's own origin. The API
answers only the bot's owner, and only for a host the bot already names in its newest 200
messages (the site message and a fixes card's pages; links inside post copy are never read,
so a link a page steered into a post never makes the server call a stranger's site). It
reads that site's home page and its icon through the same `SafeFetch` (`fetchBytes`, the
same policy and caps), keeps a PNG, ICO, JPEG, GIF or WebP of at most 64 KiB whose bytes
match its type, never SVG, and remembers the icon for a day or its absence for an hour, per
bot (one owner's read never answers another's), 200 at most, in memory. It is fetched when
the owner opens a preview, never logged, and stored nowhere else; without an icon the
preview shows the site's initial.

By default the API runs the jobs itself on an in-process queue: one job at a time, errors
logged as the bare job name, and a scan every ten minutes that queues the checks that are
due and the delivery of every approved api item, and every autopilot item, whose time has
come (its `scheduledFor`, or ten minutes after its last write). That queue lives in memory, so a restart forgets waiting
jobs; the next scan and the next Measure run queue them again. A delivery queued twice
posts once: the second finds the item claimed, and the provider sees one idempotency key.
Stuck deliveries are rescanned: an item a crash left mid-send (`delivering`) is presumed
dead an hour after its last write. An article is queued again under the same key, since a
CMS adapter finds a post it already made by its slug. An X or LinkedIn post is never sent
again on its own (neither can say whether it went out): it fails with `network`, and the
owner checks the account before Retry. A
delivery that breaks before reaching the provider (a read that failed) is counted on the
item and tried again at a scan at least ten minutes later (an hour for one presumed dead),
whatever its `scheduledFor`; the third in a row fails it with `provider`.
With `HUSH_WORKER=external` the API only queues, and `apps/worker` runs the same handlers
as graphile-worker tasks on Postgres. Either way `pnpm install && pnpm dev` needs nothing
else.

## Repository SEO in chat

The root CMO has `seo_get`, `seo_read`, `seo_prepare` and terminal `present_seo` tools.
They work without a bot computer when the optional repository provider is configured.
`seo_get` returns lightweight work summaries; source reads and the owner's selected diff
load separately. `seo_read` pins source to a commit and exposes bounded permitted files,
including repository instructions. Credentials stay in the adapter and encrypted vault.

The owner binds a GitHub App connection to one repository, base branch, website directory
and public URL in the review sidebar. A `seo` chat block opens that same panel on Preview,
with Files, Diff and Checks available. `seo_prepare` saves complete changed files with
their originals, the source commit, an explanation and optional public-page expectations.
It cannot choose a repository or supply approval. The owner's **Create pull request**
action approves only that saved version. Source changes invalidate the review. No model
tool can enable autopilot, merge a PR or deploy a website.

**SEO autopilot** is independent of social publishing and browser Auto approve. The owner
sees the repository, eligible edits, weekly PR limit and schedule before enabling it.
Only value changes to existing static HTML titles and descriptions qualify automatically;
new markup, routing, canonicals, robots, structured data and application code require review.
The limit is one to five PR reservations per UTC week, including attempts whose receipt
is uncertain. A single durable weekly task starts on Monday at 09:00 in the product's
time zone (UTC when unset); existing schedule settings are preserved. The owner can edit
the task using the existing schedule controls. Each run refreshes the bound site's public
snapshot when fetching is configured, reads the current source and reuses existing work.
Turning SEO autopilot off disables the task, and CMO work pause prevents repository writes.
Disabling or deleting the task blocks automatic PR writes and retries as well. This task
has no computer, delegation, mailbox, social proposal or CMS publishing capabilities;
existing grants for other channels do not expand its tools.
Changing the bound repository disables autopilot. Scheduled access requests are durable
chat cards; they do not manufacture consent or an authenticated session.

The workflow is **Prepared → PR open → Merged → Deployed → Verified**. Structural checks
are real but do not replace application builds; Build is explicitly not run. GitHub CI
is read for the exact PR head. Deployment requires a successful production deployment
for the exact merge commit on the product's origin. Verification additionally requires
public output to match the saved expectations after a previously observed difference.
Unavailable or already-matching baselines cannot establish a newly verified change, and
verification never claims a search ranking increase.

Repository binding, exact patches, approvals, limits, retry state and receipts persist in
the SEO repositories. Both queue implementations scan the same durable ledger, resume
only saved authority and recover matching PRs after a crash without reopening duplicates.
Database deployments need `20261013030000_seo_workflow`; installation-id-only GitHub
connections must reconnect through the verified OAuth installation flow. See
[GitHub setup](connections.md#github).

## Contextual app access

Clients opt in with `appRequests: true` on send/get. Root runs with an available computer
can call `request_app({ appId, reason })`; recurring CMO slots can also leave a durable app
request. The bounded contract accepts an allowlisted browser app ID and a reason. The
server creates an `app` message block and ends the reply. It supplies scheduled task
identity itself; model-supplied task identity is rejected.

**Sign in** opens the bot computer beside chat. `computer.openRequestedApp({ botId, blockId })`
resolves its destination from the owned pending request and rechecks authorization after
boot. It accepts no caller-supplied destination or shell command. Browser navigation begins
only after earlier computer operations have drained and an owner-wide private sign-in hold
has been persisted. All this owner's bots are barred from computer tools, including the
local surface, while the hold exists. Closing the panel, idle timers, computer shutdown,
and API restarts do not release it. The owner can reopen the computer from chat.

**Done** explicitly ends that exact hold and resumes its pending task. The server-owned
app receipt binds the response to the hold ID; delayed responses cannot release a newer
sign-in. The bot checks the current screen before continuing. Done is readiness to check
access, never verified authentication or publication permission. A standalone app sign-in
uses `computer.finishSignIn` and does not send a new task. **Continue without app** records
a skipped request; it cannot silently end a private hold.

An unanswered scheduled app request blocks only its source slot. Other slots can continue
with work that needs no blocked app; during active private sign-in, none can use the shared
computer. Scheduled requests survive unrelated messages, and become obsolete if their
source schedule is disabled, removed or changed. Resuming one preserves scheduled-run
safety restrictions instead of treating login as a new publishing grant.

Browser sessions are shared by this owner's bots. Hush stores only an opaque hold ID,
owner/bot IDs, catalog app ID, optional request ID, and start time; this flow adds no token
store, account labels or telemetry. The catalog lists browser destinations, not native API
integrations. Provider connections remain available in a contextual sidebar for official
API operations and unattended publishing.

The runtime currently offers no real local-screen adapter. Before adding one, bind the
physical device to a verified owner and enforce private sign-in across every account that
can address that device. The owner-scoped hold does not establish physical device ownership.

See [the product map](cmo-product-map.md) for the observed Okara workflows, Hush coverage,
and the remaining native execution adapters.

## Self-hosted storage

The memory repository needs no setup. For a database using the repository's migration
history, stop writers, test a restorable backup, run `pnpm db:migrate`, then
`pnpm db:generate` before restarting the updated app. The additive `bot_templates` and
`marketing_items` migrations (the second adds the `MarketingItem` table, `steps` and
`tokens` on runs, and `slot` and `model` on schedules) leave existing bots and
conversations intact, as does `marketing_item_approvals`, which adds the Feed approval
columns above and a count of deliveries that broke before reaching the provider, names the
grant of each earlier grant draft, and makes approved or delivering api items due for the
ledger scan, and `marketing_autopilot`, which adds the autopilot mandates' columns and
checks, the items' `needs`, `stoppedAt`, `takenDownAt`, `chargedMillicents` and
`remoteParts`, and the per-bot `MarketingAutopilot` settings. `cmo_work_pause` adds nullable
`workPausedAt` without altering existing schedules. For databases without
migration history, use the reviewed one-time
`packages/db/prisma/upgrades/bot-templates.sql`, `marketing-items.sql`,
`marketing-item-approvals.sql`, `marketing-autopilot.sql` and `cmo-work-pause.sql` following
[the database upgrade guide](../packages/db/README.md). Do not run both paths on the same
schema. Native review blocks use the existing message JSON storage; items are rows of their
own.

Tests use fake content and run offline: contracts cover cards, items, URL derivation and
slots; core covers scope, reply lifecycle, the item state machine, lint and the jobs
against a fake fetch; database tests execute upgrade SQL in disposable PGlite; the API
tests walk the Feed end to end over memory repositories with a scripted model, the fake
network and the fake CMS (a Social slot proposes, whether run now or fired at its time; one
tap sends a long post as a thread; a thread that breaks midway keeps its head; an approved
article arrives as HTML, live, while a grant draft stays a draft; a restart's scan sends
what the queue forgot, once; Reddit stays the owner's), and autopilot end to end: an Allow
for X, the first post held for the owner's tap, the rest scheduled within the hold, gap,
daily cap and quiet hours of the slots' zone, Stop, Edit and Post now, a post sent at its
time and charged, Take down, a removal X reports pausing the channel, Resume and Turn off.
No account details, provider credentials, telemetry, or personal-data columns are added.
