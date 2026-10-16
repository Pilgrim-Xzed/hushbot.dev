# CMO product map

Reviewed 2026-10-11 through Okara's public site, documentation, and signed-in UI using
computer use. This is a functional comparison, not a claim of complete feature parity.
No customer content, account details, private URLs, or screenshots belong in this document.

## Starting experience

Okara's [quickstart](https://okara.ai/docs/quickstart) starts with one public product URL.
It describes site research followed by product context, strategy documents, analytics,
and a populated action feed. The signed-in product has context documents, channel agents,
chat, and analytics. Some workflows are plan-gated. Its
[multiple-project guide](https://okara.ai/docs/features/multi-project) says additional
products require a paid plan and separate billing; the reviewed free-plan selector only
offered Upgrade, so a second product's research run was not executed.

Hush's CMO creation now accepts a public product URL and starts a research conversation
after saving the bot. It uses the configured model and optional computer, reads a bounded
set of public pages, and prepares a sourced brief for owner review. The research protocol
is in the Product marketing playbook. With unavailable browsing it requests supplied
content; it must never describe a site visit that did not happen. An unavailable model
leaves the request saved in chat with an explicit model error, preserving the URL after
reload. A URL is conversation content, not a
new account or credential field.

## Capability map

| Area | Observed Okara workflow | Hush implementation and remaining work |
| --- | --- | --- |
| Product context | Site-derived product profile, strategy, competitors, voice, design guide, context files, website refresh | Dedicated versioned Product brief, Campaign, Results pages; URL research; native brief review. Refresh can be requested in chat. No autonomous site-change monitor. |
| Campaigns | Channel agents read shared context; action feed groups work by agent | Shared campaign plan and one cross-channel draft review. Persistent Start work menu. The Feed and the CMO Space's Library show what needs the owner, what is going out and what shipped, each as the real post, beside drafts kept on pages, unpublished articles, the archive and the runs ahead. No campaign calendar yet. |
| Demand and communities | Reddit opportunities, reply drafts, source threads, search region and keyword preferences; Hacker News is documented | Communities prepares Reddit Feed proposals. Separately authorized Growth and Follow-up browser runs discover relevant discussions, read local rules, answer questions and support Discord communities on the selected channels, through the journal: one subreddit a day, 20 minutes between messages in a Discord channel, the exact words on the Browser copy page, and a signed-out platform skipped for the rest of the owner's day unless they sign in. No native crawler or real-time Discord gateway. Hacker News keeps its separate preparation workflow. |
| Social | X and LinkedIn drafts, brand voice, per-item publication and scheduling | The Social slot proposes X posts and threads (three a day) and LinkedIn posts (one a day) into the Feed, each shown as the real post; one tap posts through the owner's connected account with a provider receipt, and edits teach the Voice page. Without a connection the owner posts it. Under the owner's autopilot (one Allow per channel for 30 days; by default 2 a day, at least 3 h apart, never 9 PM to 8 AM, up to $5 in X fees a month), X posts go out on their own after the first, each waiting 2 h in Going out where the owner can stop, edit or post it now, and Take down deletes one. LinkedIn stays one tap per post. Separately, Growth and Follow-up runs post and reply from the owner's signed-in browser on the platforms a recurring plan's Publish and reply selected, through the journal: per-platform daily caps and spacing, quiet hours, 40 posts and replies a day in all, the exact words on the Browser copy page, and a blocked platform skipped for the rest of the owner's day. |
| Articles | Topic suggestions, long-form writing, hero image options, CMS publishing | Full articles live as versioned Space pages; the Content slot proposes one a day bound to its page, which the proposal follows until the owner taps Publish. It reaches the connected CMS as HTML, live, or as a draft under a standing grant. Under autopilot, one a day goes live on a CMS that can unpublish (WordPress, WordPress.com, Ghost, Webflow), each waiting 4 h in Going out, optionally ending with "Drafted with AI."; Take down puts it back to draft. No hero images yet. |
| SEO and GEO | PageSpeed/lab metrics, metadata issues, keyword/citation opportunities, market selection | Source-based audit and article workflow through available tools; no invented scores. Native measurements, repeatable site audits and AI citation tracking remain unimplemented. |
| Code fixes | GitHub repository connection and SEO pull requests | Optional general computer/repository work. No dedicated SEO patch review, repository connector, or automated fix-verification pipeline. |
| Competitors | Competitor list, analysis document and Pulse/intelligence entry point | Comparison workflow and research kept with the product brief. No recurring competitor-change service. |
| Creators | Influencer agent and campaign/outreach entry points | Creative/creator briefs, scripts and review criteria. No creator marketplace, contact collection, outreach sending, contracts or payout system. |
| Media | UGC scripts, render progress, completed video previews; article hero image options | Creative brief and shot-list preparation. No native media provider/render queue. Never present scripts as generated media. |
| Reporting | GA, Search Console, X metrics, traffic/revenue bar, date ranges, SEO/GEO panels | Native aggregate results review with source, period, baselines and next experiment. Search Console and GA4 aggregates through the owner's Google connection; impressions and engagements of autopilot X posts through the X connection. No revenue view or date ranges yet. |
| App access | CMS, social, code repository, analytics and messaging connections | Allowlisted browser catalog and durable exact-app request/continue/skip. This is browser access, not OAuth or verified connection inventory. |
| Extension | Installed SKILL.md sets and HTTPS MCP servers | First-party skill catalog and optional provider interfaces. No equivalent arbitrary third-party MCP installation UI. |
| Ongoing work | Daily agent generation, activity log, credit use and paid feature gates | Five preparation slots plus opt-in daily Growth and Follow-up browser runs. Publish and reply is an explicit owner choice on a recurring plan, scoped to selected platforms. Browser observations are separate from API receipts; uncertain submissions require reconciliation. Owner sign-in, model/computer access and human checks remain dependencies. No manufactured output quotas or conversion tracking. |
| Organization | Multiple products, team settings, open chats/history, rearranged/archived agents | Per-CMO Space and existing bot/task navigation. Browser sign-ins are shared across the owner's bots; product Spaces do not isolate external accounts. |

## Connections

The reviewed [integrations settings](https://okara.ai/settings) listed WordPress.com,
self-hosted WordPress, Webflow, Framer, Wix, Sanity, HubSpot and GitHub for article
publishing; X and LinkedIn for social; GitHub for code; Google Analytics and Search Console
for reporting; WhatsApp and Telegram for messaging. Article publishing allowed one
destination at a time. The public landing page marked TikTok, Instagram and Slack
delivery as forthcoming at the time of review. Public descriptions and documentation
are claims; paid end-to-end publication was not tested.

Hush requests access only when a concrete task needs it:

1. The bot saves a typed app request with a short reason and stops its reply.
2. The owner opens that exact app in the owned computer. The server resolves the
   destination from the current saved request, including checks after computer boot.
3. The owner signs in outside chat, then continues. The bot observes the screen to
   check access; the response does not assert that sign-in succeeded.
4. The owner can continue without the app. The bot uses supplied facts and drafts,
   identifying the blocked step.
5. Durable receipts and a stable request nonce prevent duplicate continuation after
   a lost response. Old requests cannot launch an unrelated app or resume old work.

Credentials stay in the computer/provider boundary. Where an adapter exists (X, LinkedIn,
Google, GitHub, WordPress, WordPress.com, Webflow, Ghost), the owner connects it under
Settings → Connections instead: the token is sealed by the adapter into the `Secret` table
(AES-256-GCM under `HUSH_VAULT_KEY`), core holds only an opaque reference, and no account
label, handle or email is stored ([docs/connections.md](connections.md)). No outbound calls
occur merely because a catalog entry or workflow menu is rendered. Browser sign-in does not
authorize posting, scheduling, spending or granting additional permissions; the owner's tap
does, on a publish card or in the Feed, one item at a time, or a standing grant for drafts,
or the owner's autopilot mandate for X posts and live articles. A recurring plan's
**Publish and reply** choice separately authorizes browser work on selected platforms,
including Threads, Instagram and Discord. Account access alone is not that instruction.

## What still needs the owner

Autopilot runs the marketing without a tap after one Allow per channel. Everything below
still needs the owner, because a platform rule, money or safety requires it:

| Needs the owner | How it surfaces |
| --- | --- |
| Turning a channel on, raising a limit, quiet hours, renewing every 30 days | The Feed's Autopilot card and its consent sheet; `Ends {date}` with Renew, and a notification three days before |
| The first post on a channel, once | Needs you, `First post`; once it is out, the channel's other first-post holds go out on their own |
| Copy the gate holds: sensitive, without the critic's explicit pass, or an article longer than the critic reads whole (20,000 characters; the lint and the sensitive screen read the whole page) | A Needs you chip; it expires if ignored and never blocks the channel |
| Anything after a breaker: a removal, a refusal, two failures, a reconnect, fees used | The channel reads paused, with a notification and Resume; a rate limit resumes on its own after 24 hours, and its held posts go out again at the next run |
| Three Stops in a week under one mandate | The mandate ends and the channel is back to asking; the owner allows it again |
| Reconnecting an account, new accounts, sign-ins, passwords, codes, human checks | Connections; a line on the card with Open computer; the run's outcome on the Schedule tab |
| Money beyond the X fee limit; ads, boosts and purchases | Never done; the fee limit pauses X |
| LinkedIn Feed posts | Each needs the owner's Feed approval; separately authorized browser tasks follow their saved scope |
| Reddit Feed items and Hacker News preparation | The owner handoff remains; separate Reddit browser work follows owner authorization and current community rules |
| Browser posts, replies and community support | No per-action tap on the platforms the campaign's Publish and reply selected: the journal enforces the caps and scope, keeps the words on the Browser copy page and skips a signed-out platform until the owner signs in on the bot's computer; Pause publishing holds the slots; other actions need their own task scope |
| Site fixes and pull requests | They stay handoffs: nothing delivers them yet |
| A new channel or a higher limit | The bot suggests it; only the owner turns it on |

Before autopilot is offered on a real account, the operator settles two things:

- **X's consent.** X requires express, informed consent before anything is posted for
  someone. Whether a 30-day mandate with versioned consent text, the wait in Going out and
  Stop is that consent is open, for the operator or their counsel. Until it is settled,
  nobody allows autopilot on a real X account: it is built and tested against the fake X
  only, and the Allow on a real account waits for that answer.
- **X's prices.** The read price autopilot counts against the fee limit (500 millicents a
  read) is an assumption, as are the post prices until checked against X's current price
  list; check them before autopilot runs on X, including whether a bare domain such as
  `example.com` (counted today as a plain post) costs the link price. X has not documented what a second delete
  of an already-deleted post answers: the adapter counts a 404 or a not-found answer as
  done, so check that once against a test post.

## Interactive design

- **Start:** Product URL → visible research run → sourced brief → next useful action.
- **Decide:** One necessary question or review checkpoint at a time.
- **Review:** Compact chat artifact → document side panel → exact edited snapshot.
- **Connect:** Exact app and reason in chat → computer handoff → explicit continuation.
- **Learn:** Supplied aggregate evidence → uncertainty → one bounded next experiment.
- **Discover:** Persistent Start work menu fills the composer and preserves existing drafts.

The interface uses Hush typography, semantic tokens, native controls, responsive panels,
and spacing. It does not copy Okara branding or create a parallel dashboard design.

## Remaining execution layer

Full native parity requires separately implemented, optional adapters and durable jobs:

1. Provider-neutral capability discovery and verified access, with credentials held only
   by adapters or a user-controlled secret service.
2. Destination and content-revision-bound publish/schedule proposals, explicit owner
   authorization, idempotency, cancellation, and provider-confirmed success/failure receipts.
3. CMS mappings and full-document revision review; source-linked opportunity records and
   calendar entries derived from actual jobs.
4. Aggregate report imports and SEO measurements with provenance; no event-level records
   or product telemetry.
5. Optional media job adapters with visible cost, output receipts and retry semantics.

Feed publishing goes through the ledger and its gates: the owner's tap, a draft grant, or an
autopilot mandate, each checked in code. Until 2026-10-16 this document said browser posting
on social sites would not ship (the hands-off gate on unreviewed runs); PRs #46 and #49
reversed that. Browser posting goes through the journal instead: the schedule's platform
scope, per-platform caps and spacing, quiet hours, a daily total, the Browser copy page and
day-long blocks, with no Feed receipt ([bot-templates](bot-templates.md#browser-growth-and-community-work)).
Provider conformance tests must stay deterministic and offline. Real service validation
requires an intentionally connected test destination.
