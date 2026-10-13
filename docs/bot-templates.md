# Bot templates and marketing review

The first-party catalog is pure metadata in `packages/contracts/src/bot-templates.ts`.
`bots.create` accepts `templateId: "cmo"` and an optional `clientNonce`. Keep that nonce
stable while retrying one creation; use a new nonce for a different bot. Its owner-scoped
hash determines the bot ID, so a lost response or process restart does not create another
bot. Ordinary bot creation remains unchanged.

A template names its skills (`skillIds`) and its Space pages (`pages`). A CMO starts with
`product_marketing`, the orchestrator, plus ten channel skills: `seo`, `geo`, `reddit`,
`hacker_news`, `x`, `linkedin`, `articles`, `site_fixes`, `ugc_video` and `influencer`.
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
`## Changed since last run` and `## Pages`, Campaign's `## This week`, Results'
`## Aggregate results`, Experiments' `## Running` and `## Done` (the four the weekly review
rewrites, `CMO_REVIEW_HEADINGS`), and on each skill page `## Changed since last run`,
`## Instructions` and `## Proposals`. No schedules exist until the owner confirms a plan.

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

No item goes to a social site through the bot's browser. The playbooks forbid posting,
commenting, voting, liking or following from its browser on X, LinkedIn, Reddit or Hacker
News, since each of them bans scripting its site, and code refuses to queue such an item: a
publish item on one of those channels with path `browser` is refused at tool input
(`Social posts never go out from your browser. Use "api" with a connected account, or
"handoff".`), and `propose_post` has no browser path. A stored card that holds such an item
still reads. A post leaves through the owner's connected account, after the owner's tap or
under their autopilot, or the owner posts it. Every Reddit item is the owner's to post, and
the earlier opt-in for Reddit posting from the bot's browser is gone. Hacker News is
coach-only: it gets a checklist and never an item. On a run nobody reviews (a scheduled
run, or Auto approve) the bot's computer itself refuses clicks, typing and keys on those
sites, the other social networks and webmail (the hands-off gate); reading and scrolling
stay.

Confirming a plan is what schedules work. The server maps each selected channel id to a
skill (`channelSkill`: `twitter` → `x`, `hn` → `hacker_news`, `blog` → `articles`, and so
on; an unknown id maps to nothing), enables those skills on the bot, and upserts the five
template slots from `CMO_SLOTS` as schedules:

| Slot | Time | Days | Effort | Computer | Skills |
| --- | --- | --- | --- | --- | --- |
| Measure | 07:00 | every day | low | no | none: refreshes the Site snapshot and, once a week, records the [weekly review](#the-weekly-review) |
| Search | 07:30 | every day | medium | no | `seo`, `geo` |
| Communities | 08:00 | every day | medium | yes | `reddit`, `hacker_news` |
| Social | 08:30 | every day | medium | no | `x`, `linkedin` |
| Content | 09:00 | Tue, Thu, Sat | high | yes | `articles` |

Every slot starts fresh. Its time is pushed back by a stable 0–19 minutes derived from the
owner's opaque id (`slotMinuteOffset`), so one zone's owners do not all boot at once, in the
zone the answer carried (`marketingAnswer.timeZone`, IANA) or UTC. Measure is always
enabled; another slot is enabled when the plan selected one of its skills and disabled
otherwise, so deselecting a channel on a later plan disables its slot while the skill stays
enabled. The model never creates schedules; the owner's confirmation does. `ugc_video`,
`influencer` and `site_fixes` have no slot and run when asked in chat.

A slot schedule carries `slot` (the UI shows a **CMO** badge and hides delete; the API
refuses to delete it). The owner may set `model` on any schedule, one of the system's
models, and **Run now** (`schedules.runNow`) claims and starts it at once, returning a null
`runId` while the bot is busy. A scheduled run cannot show cards. Its instruction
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
edited. When no skill is due and the site did not change, it reads only `Nothing is due.`
and the run ends. Otherwise each due skill follows its routine and proposes into the
owner's Feed with the propose tools (below); it never presents a card and never writes
posts as page text. Measure's digest is the weekly review's, appended only when the review
is due (below); Measure never proposes, and its instruction no longer has it write on
Results. A slot schedule an
older template version wrote (the earlier instruction, or Social at `low`) is brought up to
date when it fires or the owner runs it, keeping the skills its instruction named and an
effort the owner chose once the digest arrived; an owner's own instruction is never
replaced.
Each run records its steps (tool calls and model turns) and tokens on the Run; the Feed
shows the bot's runs today against a cap of 40, which Phase 1 reports and does not enforce.

Under the owner's autopilot a run's instructions change in three places. The template
paragraph's last sentence becomes `Posts and articles go out only through your proposals
and cards: under your owner's autopilot after a wait they can stop, otherwise after their
tap. Messaging, spending and schedules require their explicit instruction.` whenever a
mandate is live (`publishingSentence`); a scheduled propose run names the channels it is on
for (`Autopilot is on for X (up to 2 a day) and articles on Blog (1 a day): …`), and the
drafts paragraph no longer says nothing else goes out without a card. Every run nobody
reviews that has a computer (a scheduled run, or Auto approve) is told
`Nobody reviews this run, so never post, comment, vote, like, follow or message from the
browser on any social site or mail.` A scheduled run of the root CMO with a live mandate
first re-gates held proposals, then builds its digest. When a slot run stops for the owner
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

The tool input is `{ card, version? }`; version defaults to 1. The server supplies the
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

Confirm, revise, approve and experiment record only the exact snapshot selected; they do
not authorize publishing, messaging or spending. Confirming a plan is the one decision with
an effect beyond the snapshot: it sets the bot's daily slots above. Authorize and apply let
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
`waiting` (the owner will post it), `browser` as `authorized` (the bot works it in its own
browser, never on a social site), and `api` as `authorized` at the owner's connected
destination, delivered by `publish.deliver` ([connections](connections.md)); a destination
that is gone makes it a handoff. Applying a fixes card creates one `fix` item per selected
fix on channel `site`, `waiting` by handoff, with the body
`<kind> on <url>: <before> → <after>`, the page's URL and the change itself as `fix`
(`kind`, `before`, `after` and `why`), so the Space can show it as the search result before
and after. The wire carries `fix` on fix rows only, and a stored one that no longer reads
is left out.

### Proposals

A scheduled run of the root CMO cannot show a card, so it proposes into the owner's Feed.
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
  between the two bodies' sets of lowercased words, with every link's `utm_*` parameters
  stripped first (`stripUtm`), answers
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
attended root runs and on scheduled runs with a computer, the cases where the bot works
from its own browser, which the playbooks forbid on social sites.

## The weekly review

The growth loop runs on the schedules, within the owner's limits. Measure reads the results
every day; once a week it reviews the week before and sets the week ahead: each channel's
posts, up to five topics and one X experiment. Code counts and judges, the bot decides
inside the limits, and code records the decision.

**When it is due.** On a Measure slot run on or after the owner's local Monday, in the CMO
slots' zone (`cmoTimeZone`), while the stored plan is not this week's; a missed Monday
catches up later that week. Only then does code append the review digest to the run's
message and offer `plan_review`, and only to a scheduled run of the root CMO's `measure`
slot. Measure's instruction (`slotInstruction`, effort `low`):

> Slot Measure. Read the Product brief's ## Summary for the site URL and call site_snapshot
> with it; the Site snapshot page updates on its own. If the digest at the end of this
> message says "Weekly review due", read the Campaign page, then call plan_review once: what
> last week taught, this week's X experiment or none, each channel's posts for the week and
> up to five topics. Otherwise end the run. Do not propose posts and do not present cards.
> Claim saved only after a tool confirmed it.

**What code counts.** The reviewed week is the previous local Monday to Sunday, by
`publishedAt`. For each channel: what went out (published plus removed) and what was
removed; on X, how many have an X sample, the views and the engaged rate (Σ engagements ÷
Σ impressions) from each item's latest X sample; and "visits so far", which adds, over the
items published that week, each item's latest Google sample once (samples are cumulative,
so several are never summed). LinkedIn shares no numbers, and Reddit counts what the owner
posted. A number nobody measured is left out, never written as 0. The digest holds counts,
the experiment and the plan, never an item's title or body, within its 1,600 characters,
for example:

```
Since your last run:
- Weekly review due (week of 5 Oct).
- X: 12 out · 0 removed · 9 measured · 4,210 views · 2.9% engaged · 31 visits so far.
- LinkedIn: 3 out · LinkedIn shares no numbers.
- Reddit: 2 posted by your owner.
- Articles: 1 out · 85 visits so far.
- Experiment on X (Open each post with a question): 3.6% vs 2.6% before, 12 posts: better.
- Plan now: X 14 a week · LinkedIn 3 · Articles 2. Most: X 14 (your owner's autopilot), LinkedIn 7, Reddit 14, Articles 3.
- Your owner edited 2 of 15 and stopped 1.
```

**The verdict is code's.** An experiment is one change on X for one week. `experimentVerdict`
compares X's engaged rate from `startsOn` to `endsOn` with its rate over the 14 days before
`startsOn`: `too few posts` when either side has fewer than 4 posts with samples
(`EXPERIMENT_MIN_POSTS`) or no views; otherwise a change of 15% or more
(`EXPERIMENT_THRESHOLD`) either way is `better` or `worse`, and anything less is
`no clear change`.

**`plan_review`** takes what last week taught (`learned`, at most 200 characters), this
week's X experiment (`{ change }`, at most 160) or null, `cadence` (posts this week on `x`,
`linkedin`, `reddit` and `cms`; a channel left out keeps its number), one to five `topics`
(80 characters each) and, optionally, `ownerAsk` (160): what only the owner can change.
Each channel stays under its ceiling (`planCeiling`): X seven days of its daily proposal
limit (21), or of the mandate's daily cap under the owner's autopilot (14 at the default cap
of 2), so a plan never spends more than the owner allowed; LinkedIn 7, Reddit 14; and
articles the Content slot's days times the daily article limit (the `cms_publish` mandate's
cap under autopilot). It refuses in fixed words:

- `This week's review is already recorded.`
- `{Name} isn't in your owner's plan; leave it out.`
- `{Name} takes at most {n} a week within your owner's limits.`
- `An experiment needs X with at least 4 posts this week.`

**What code records.** On success code, never the model:

1. stores the plan on the bot's `MarketingAutopilot` row by compare-and-set (`weekOf`, the
   merged cadence, the topics and the experiment with its days; the same change again keeps
   its first day), and the review beside it (`weekOf`, each channel's numbers, the
   experiment it judged with its verdict, `learned` and `ownerAsk`);
2. rewrites four sections on pages it finds by role, re-reading each page first and writing
   as the bot:
   - Results › `## Aggregate results`: a `### Week of 5 Oct` entry goes first (each
     channel's numbers, what was tried and its verdict, what was learned); twelve are kept,
     and the text above the first entry stays as it was;
   - Experiments › `## Running`: this week's experiment and its days, or `None this week.`;
   - Experiments › `## Done`: the experiment just judged, with its verdict, newest first;
     twelve are kept, and the text above the first entry stays;
   - Campaign › `## This week`: the week's posts per channel (under autopilot, or a tap per
     post), the topics and the experiment, added when the page has no such section;
3. answers the model that it recorded the review and which pages changed.

The rows are the record and the sections are their renderings: an edit to one lasts until
the next review, and the allowances, the digest, the Feed and Results read the rows, never
the pages. A stored plan or review that fails its schema (`WeeklyPlanSchema`,
`WeeklyReviewSchema`) reads as absent: the Feed still reads, and the review is due again.
Their text is never logged. A Space made before the weekly review keeps its Results page's
`## Next experiment` as written, and nothing writes there again; new Spaces have no such
section.

**The plan drives the week.** While this week's plan sets a channel's posts, its daily
allowance is `planQuota = clamp(ceil((target − done) ÷ daysLeft), 0, dailyMax)`: `done`
counts the channel's proposals this local week before today (outdated ones aside),
`daysLeft` its slot days from today to Sunday, and `dailyMax` its daily limit.
`propose_post` and `propose_article` take the lower of the limit and the allowance, and the
propose digests add lines such as `Plan: X 5 of 14 this week; today up to 2.`, the topics,
and `Experiment on X this week: {change}.` Without a plan the daily limits stand. The
review never turns a channel on, raises a limit or passes a mandate's cap: it says so in
`ownerAsk`, which the owner reads as `Your CMO suggests: …`.

**Tagged links.** `propose_post` tags links to the owner's own site (its host, with or
without `www.`) in X and LinkedIn posts, after the duplicate check, with
`utm_source={channel}&utm_medium=social&utm_campaign={campaignTag(id)}`, where
`campaignTag` is the item id's first 16 characters (`tagOwnLinks`,
`packages/contracts/src/utm.ts`). It replaces any `utm_*` already there, keeps other
parameters and the fragment, skips links that carry credentials, changes nothing when run
twice, and leaves the body untagged when the tags would push it past the channel's limit.
Reddit is never tagged. `analytics.pull` reads each item's Search Console and GA4 figures
by that tag, and keeps the day's 7-day site totals as one `MarketingMeasure` row (clicks,
impressions, sessions; aggregate counts only, kept 120 days). A figure no connected property
of its kind reads (visits with Search Console alone, clicks and impressions with GA4 alone) is
stored as null and shown as "No reading", never as 0.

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
  the bot, read from the chat for the previews and stored nowhere;
- `review` and `plan`: the latest weekly review and the plan it set, each read with its
  schema and left out before the first review or when the stored one no longer reads, so
  one bad row never fails the Feed.

The new fields are optional on the wire, so an older API still parses; the web then falls
back to `waiting`. `items.list` returns up to 100 newest first, narrowed by status.

`autopilot.get` is the Autopilot card's one read: the bot's settings (quiet hours and the
slots' zone, the AI line, a whole-bot pause, a version for `autopilot.set`), a row per
channel whose skill is on (its state, destinations, live or recently ended mandate, today's
sends, the queue, fees used, and whether the first post still needs the owner), and the
slot runs of the last day that stopped for the owner (a human check, the owner needed on
the computer, or a plan to pick). Every owner action (`allow`, `set`, `pause`, `resume`,
`turnOff`) answers the same view ([connections](connections.md#autopilot)).

The CMO Space's Library reads the same `feed.get` for Needs you, Going out and Shipped, and
`marketingSpace.get` for the rest: post blocks kept on the Space's pages that no item took
up (dropped when an item has the same body, or the same channel and title; at most 50 a
page and 100 in all), article and video pages under Media that no item names (100), the
skipped, expired and outdated items (50), and the enabled slots' runs over the next 14 days
(120), with `runsBlocked: "needs_plan"` while a slot waits for a plan. A task session reads
its parent's Space; another owner's bot, or one that is not a ready CMO, is `NOT_FOUND`.

`marketingSpace.results` is Space › Results' one read: twelve Monday-start weeks of what
went out (published or since removed, by `publishedAt`, in total and by channel, the current
week last), how many of those are live and how many removed, the edit-free rate, the five
items with the most visits by their latest Google sample (then clicks; an item Google never
measured, or that brought nothing, is not listed; a figure nobody read is null), and up to 90 days of the owner's own
`MarketingMeasure` totals, oldest first, absent before any. Its weeks follow the CMO slots'
zone, as the weekly review does, so the review, This week and the bars agree; the reader's
`timeZone` counts only while the CMO has no slots. A task session reads its parent's;
another owner's bot, or one that is not a CMO, is `NOT_FOUND`. None of these reads is gated
by the plan, and none logs.

The **Feed** tab beside a CMO's chat opens on a strip (Needs you · Shipped · Runs today ·
Edit-free) and a **Notify me** switch. From the first weekly review a **This week** card
sits under the Autopilot card: the reviewed week's numbers per channel, what was tried and
its verdict, what was learned, this week's experiment and plan, and `Your CMO suggests: …`
when the review asked something of the owner, with **Open Results**. It is hidden while the
stored review does not read, and the same card heads Space › Results. Then three sections:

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
  canonical ok). The Measure slot asks for it through `site_snapshot`, and every snapshot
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

## What Phase 2 adds

Phase 1 ships no publishing API: every item leaves by handoff (copy, link, **I posted it**)
or the bot's own browser, and the `api` path is folded into handoff. Phase 2 adds a
Connections hub with provider adapters behind the core interfaces (CMS, X, LinkedIn,
GitHub, analytics), a `publish.deliver` job that is idempotent and refuses stale items,
standing grants limited to CMS drafts and pull requests, and a critic pass before cards.
Nothing in Phase 1 stores a connection, a token or an account identity.

## Contextual app access

Clients opt in with `appRequests: true` on send/get. Attended root runs with an available
computer can call `request_app({ appId, reason })`. The bounded contract accepts only an
allowlisted browser app ID and reason; the catalog includes Ghost, Substack, Medium,
Threads and Hacker News. The server creates an `app` message block and ends the reply.
`computer.openRequestedApp({ botId, blockId })` resolves the URL from that owned, latest
pending request, rechecks authorization after boot, and takes owner control. It accepts no
caller-supplied destination or shell command.

The owner can open the app, sign in through the computer, and Continue, or continue
without it. `appAnswer` and the server-only app receipt use the same durable response
pattern as marketing reviews. A continued queued run returns control and observes the
screen before proceeding. Replaying a completed response cannot reclaim control. Continue
records readiness to check access, never verified sign-in or publication permission.
Browser sessions are shared by this owner's bots; this flow adds no connection registry,
OAuth token store, account identity fields or telemetry. The catalog contains browser
destinations, not claims of native API integrations.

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
`remoteParts`, and the per-bot `MarketingAutopilot` settings, and `marketing_growth`, which
adds the weekly review's `plan` and `review` to those settings, a fix item's `fix`, and the
`MarketingMeasure` table (one row of aggregate counts per bot and day, deleted with the
bot). For databases without migration history, use the reviewed one-time
`packages/db/prisma/upgrades/bot-templates.sql`, `marketing-items.sql`,
`marketing-item-approvals.sql`, `marketing-autopilot.sql` and `marketing-growth.sql`
following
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
time and charged, Take down, a removal X reports pausing the channel, Resume and Turn off;
and the weekly review: Monday's Measure run records it once, the Feed and Results show it,
its sections land on the pages found by role, and Results counts its weeks in the slots'
zone whatever zone the reader sends. No account details, provider credentials, telemetry,
or personal-data columns are added.
