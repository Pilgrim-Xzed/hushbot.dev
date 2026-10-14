# Grok Bot, OpenAI dots and Hush: study and build plan (2026-10-14)

This study covers what Grok Bot and OpenAI dots are, how people actually use them, what makes
them feel fast and where they fail. It then sets out what Hush, including the CMO bot, should
build to match their efficiency and then beat them. It is written for the owner deciding what
to build next.

How it was made: researchers read the public docs, changelogs, forums and reviews of Grok Bot,
dots and the AI-marketing peers. Auditors read this worktree: shipped `dev` plus the
uncommitted coding, SEO and CMO work on the current branch. Each area then went through two
independent verification passes. Refuted claims were removed and corrected ones were fixed.
Claims nobody could confirm are marked. No competitor account was used, and nothing here is
customer content.

Limits: the shared web-search budget ran out, so the last checks used direct fetches of
primary pages only. `x.ai/changelog/bot`, `help.x.com` and `x.com` returned 403 or 402. Grok
changelog details (v0.69–0.70) and X's help-center automation page are therefore unverified
here. X's developer guidelines and API changelog were readable. Reddit was not read directly.

Legend:

- **(1 source)**: a competitor fact backed by a single source.
- **(unverified)**: no fetched primary page confirmed it.
- **(vendor)**: a vendor-published claim or number.
- **(in flight)**: present in this worktree but uncommitted.
- Status words: **ahead**, **parity**, **behind**, **missing**.

Companion documents: `docs/research/grok-bot-desktop-audit.md` (Grok desktop inspection,
stream work), `docs/research/agent-computer-interface.md`, `docs/research/okara-study.md`,
`docs/research/coding-engine-study.md`, `docs/cmo-product-map.md`, `docs/bot-templates.md`,
`docs/connections.md`.

---

## 1. Summary

### Where Hush wins

- **Publishing with receipts.** Hush publishes natively through the X, LinkedIn and CMS APIs
  and keeps a ledger with receipts and liveness checks at 1, 7 and 30 days. Every post passes
  deterministic lint and a model critic, and autopilot runs under caps, quiet hours, a fee cap
  and circuit breakers. Grok's X access is read-only, and dots publish only through
  third-party scheduler plugins.
- **Safety enforced by the machine, not by a model.** The VM refuses unattended clicks and
  typing on 25 social, mail and ads hosts. Both rivals rely on model review and rules written
  as guidance. The gate has holes to close first (W1-03).
- **Memory the owner can read and fix.** Spaces pages, plus a Voice page that learns from
  edits. dots notes cannot be viewed or edited, and Grok has no manual memory control.
- **Honest progress and a better viewer.** Text streams live, each tool gets an activity line
  with its outcome, the viewer sends only changed regions, and human checks are detected in
  code. A dots reviewer saw only "thinking".
- **Cost and model control.** Model and effort can be set per bot and per schedule. Pricing is
  flat by bot count, and "Nothing due" slots cost nothing (in flight). Neither rival publishes
  its ongoing allowance.
- **Privacy and network.** No PII and no telemetry. Egress goes through a dedicated static
  address or per-bot "Through your Mac", which fails closed. One qualifier: inference goes
  through a hosted gateway, and the sandbox provider can read what runs on the machine.

### Where Hush loses

- **The owner cannot talk to a working bot.** Send is disabled during a run, and scheduled
  CMO slots lock the bot's only chat. Grok gives a new message priority over the current turn.
- **No routines from chat.** Bots cannot set up routines, reminders or watches in
  conversation, schedules fire at most once a day, and there are no event triggers.
- **Attention.** Notifications cover only CMO bots and only while the window is open. There is
  no dock badge, no push, and no phone path beyond a browser tab.
- **Slow, costly steps.** Perception is screenshot-only and there is no web-read tool.
  Screenshots pile up within a run. Launch and the first open of a bot each cost 2–4
  sequential round trips.
- **An incomplete growth loop.** There are no inbound replies, and metrics exist only for X
  posts autopilot sent. UTM tags are never applied and followers are not tracked. Instagram,
  Threads, TikTok, YouTube and Bluesky are missing, and posts are text only.
- **Bots and files.** There is one template, and bots cannot be edited, deleted or
  duplicated. Files go in as text only, and nothing comes out.
- **Ship blockers.** Image v0.0.7 is unpublished. The E2B overlay omits the browser
  extension, and Daytona machines have no gate. The in-flight owner-wide lock serialises every
  bot and stalls Take over.
- **In flight and against platform rules.** Attended browser posting has the bot itself press
  Post on X and LinkedIn. X's developer guidelines treat browser automation outside the API as
  grounds for permanent suspension, and LinkedIn User Agreement 8.2 bans bots that post.

### The 10 moves that matter most

| # | Move | Why | Roadmap |
|---|---|---|---|
| 1 | Unblock and harden the bot computer: ship the image with the extension, gate Daytona and Auto approve, close the gate's holes, and swap the owner-wide lock for a shared/exclusive one | Scheduled CMO slots that use the computer can't act today, and the in-flight lock serialises every bot | W1-03, W1-04, W1-05 |
| 2 | Replace "the bot presses Post" with "the bot prepares, you press Post" on the bot computer; anything unattended goes through official APIs | The only growth model X and LinkedIn tolerate in 2026 | W1-02, W2-03 |
| 3 | Let the owner talk to a working bot, and move scheduled runs out of the main chat | The most visible "feels slow" moment | W2-01 |
| 4 | Routines, reminders and watches created from chat, with run caps enforced in code | Both rivals have this, and Hush's intro already promises it | W2-02 |
| 5 | One "Needs you" place across bots, with local notifications, a dock badge and hide-on-close | Unattended work stalls unseen | W1-06 |
| 6 | Cheaper steps: one-round-trip launch, a web-fetch tool, screenshot pruning, JPEG observations, a parallel run preamble | Speed is round trips and model steps, not pixels | W1-07, W1-08, W1-09 |
| 7 | Close the CMO growth loop: onboarding that fills every page, UTM tags, own-account numbers, a weekly Results card that changes the next plan, approve-the-week | Measurement is the biggest quiet gap | W2-05, W2-06, W2-07 |
| 8 | An engagement desk: mentions and comments become drafted replies the owner sends, plus a daily "worth engaging" list | Replying is the strongest compliant growth lever, and nothing creates reply drafts today | W2-04 |
| 9 | More networks and media: Bluesky and Threads first, then a media pipeline, then Instagram, YouTube and TikTok through official APIs | A plan that picks Instagram silently does nothing today | W3-01, W3-02, W4-01 |
| 10 | Bot management, templates and files | Plan caps make every experiment permanent | W2-08, W3-03, W3-04 |

Before any of it, land or park the in-flight work (§9.1). It already contains half of the
answers: setup intent, work pause, zero-token slots, private sign-in, the SEO lifecycle and
durable coding tasks.

---

## 2. Grok Bot

### 2.1 What it is

Grok Bot is xAI's messaging-first app of "always-on AI teammates", in beta since 2026-08-11.
It is built, hosted and billed through Cursor (Anysphere). You create named bots, one job
each, and chat with them like coworkers.

All bots on an account share one persistent cloud computer: a Firecracker microVM per user
with a browser, a terminal and `/workspace`, hosted in the US by Cursor. Each bot drives its
own screen and runs one computer-use task at a time, and work continues with the laptop
closed. xAI says plainly that bots and screens are not a security boundary. Sign-ins, files
and CLI credentials are shared, and they survive deleting a bot.

Access comes with Cursor Pro/Pro+/Ultra/Teams, the SuperGrok tiers and X Premium+, plus the
2026-10-12 X subscription bundle; sources disagree on its multipliers. Usage is a weekly pool
of unpublished size. On-demand usage has a monthly limit that is not a hard stop mid-run.
There is no model picker, and press reports routing to third-party models (press only, not in
the docs).

### 2.2 Features

| Area | Feature | Notes |
|---|---|---|
| Bots | Named single-job bots | Edit Profile sets name, label, avatar and a description that holds durable rules. Duplicate copies skills and routines but not history or memory. Pin, hide, delete; files and sign-ins remain after delete. |
| Computer | One computer per account, one screen per bot | Bots browse in parallel, one computer task per bot. Settings → Computer has Update and Reset; Recover appears only from the error state. Disk Saver deletes nothing without confirmation. Hibernation is (unverified). |
| Computer | Viewer | noVNC in an Electron webview, from Hush's own inspection of v0.68.1. 1920×1200 screen and faster actions in v0.69–0.70 (unverified: changelog returned 403). |
| Network | Route traffic through your desktop | The cloud computer's web traffic exits from the user's desktop IP. Otherwise egress uses static IPs shared across customers; no dedicated IPs. |
| Local | Commands on the user's own Mac/PC | Ask every time (default), Always or Never. |
| Sign-in | Take over / I'm done | The human does only the blocked step (password, 2FA, CAPTCHA, payment), also from the phone. |
| Sign-in | Masked secret cards | Write-only and never shown to the bot; can fill into a page. Hardware security keys work on Mac and Windows with approval per use. Passkeys and biometrics do not work on the bot computer. 1Password fills approved one at a time are (unverified). |
| Approvals | Cards and Auto Review | Allow once / Always allow / Deny. A model-based Auto Review applies Ask-first and Allow-automatically rules. Approvals from unattended work expire after about 10 minutes and the action does not run; choosing "Always allow" on an expired card still saves the rule. A check of the owner's messages before irreversible actions (v0.69) is (unverified). |
| Connectors | Connect apps, attached with @ | The docs say to prefer a connector over browsing. Gmail (several accounts), Google Calendar, Slack, Notion, Sheets, Drive, Zoom, an Email plugin and an X plugin; Composio bridges 1,000+ apps. Outlook, Salesforce, HubSpot and QuickBooks are named only in press (unverified in primary docs). |
| X | Read-only X | Without an account: search, posts, mentions, quoters, reposts, counts, trends. The X plugin adds DMs, bookmarks, home timeline and who liked your posts. No posting tools. Analytic X search (2026-10-08) needs no connector. |
| X | Tag @bot on X | Hands a post, its parent and any quotes to the user's main bot. Not available for accounts in the EU, UK, Australia, Iceland, Liechtenstein or Norway; silent on video and GIF posts. |
| Email | The bot's own address (2026-10-09) | Every outgoing message shows the full draft and waits on Send, routines included. At most 50 recipients; first contact goes to one recipient with an unsubscribe line; sending stops on bounce or spam. Inbound mail can trigger routines. |
| Payments | Stripe Link | A single-use card per approved spend (US first, Aug 28). X Money is (unverified). |
| Skills | Skills and Teach a task | Skills are shared by all bots and invoked with `/`. Teach records up to 10 minutes of the screen (no microphone) and turns it into a draft skill; desktop only, rolling out gradually. |
| Routines | Schedules and triggers | Up to 50 per bot, at least 5 minutes apart, the 20 latest run records kept. A test run does real work. Routines pause after a long owner absence. Triggers: Slack, GitHub, Linear, Sentry, PagerDuty, email to the bot, webhook. Teams is (unverified). |
| Multi-bot | Groups and handoffs | Group chats of 2–6 bots (approval, secret and draft cards don't appear in groups). Asynchronous bot-to-bot messages. Coding is delegated to Cursor Cloud Agents. |
| Chat | Steering and keyboard | A direct message takes priority and can redirect the current turn; "Stop now" ends work but undoes nothing. Cmd+K, Cmd+N, Cmd+1–9, Cmd+D dictation; cross-chat search is still rolling out. Voice chat and voice memos. |
| Files | Attachments and result cards | Up to 6 attachments: 25 MB for documents, images and audio, 200 MB for video. Results come back as cards. |
| Attention | Notifications | Per-bot toggle that fires when a bot finishes or needs input, suppressed while focused. Dock badge; Needs attention, unread and working states. |
| Mobile | iOS/iPadOS 18+, Android 9+ | Approve steps, take over for 2FA or CAPTCHA, Send or Discard drafts, pause routines. Editing and testing routines need the desktop. Android's share sheet takes text only. |
| Templates | Share and marketplace | Templates by public or team-only link. The marketplace launched 2026-09-04. About 66 unique bots across its 54-bot team list and 25-bot marketing list (13 appear in both), each credited to an individual creator. An in-chat template finder is (unverified). The "dr eggbot" template builds bots. |
| Teams | Team Bots (2026-09-28) | One bot per team with its own Slack app and private DMs; enterprise controls. |

### 2.3 Use cases

| Use case | Who | How it works | Evidence |
|---|---|---|---|
| Overnight sales research and drafted outreach | Sales, founders | Scores about 25 CRM accounts against the ICP, finds up to 3 contacts each, drafts email and LinkedIn messages; a nightly routine stops at the review list | Official use-cases page |
| Talent scout | Recruiters | 20 candidates with evidence, excluding people already in the ATS; drafts without contacting anyone | Official |
| Paid-media monitoring | Performance marketers | Spend against budget and target CAC; proposes reallocations; budget changes need approval | Official; marketplace has Ad Spend Watch and Paid Media Report Desk |
| Expense reconciliation | Finance | Weekly summary, receipt matching, exceptions with policy citations | Official |
| Bug reproduction packs | Engineering | Reproduces in staging; steps, screenshots, minimal test; can start from a Slack trigger | Official |
| Account-health watch list | Customer success | Ranked weekday list with evidence; never contacts customers | Official |
| Chief-of-staff daily digest | Executives | Only the items tied to the user's priorities, each with source and next step | Official |
| Procurement savings (Haggle Bot) | Finance | Finds unused seats and cheaper options, drafts counter-offers; never spends | Official template; "$100K+ saved in week one" (vendor) |
| Social Media Manager | Founders | Studies posting history, drafts posts and parks them for the owner to publish | Official use-case gallery |
| Engagement digest (Compelling Events Monitor) | B2B founders | Watches target accounts and sends a digest of posts to engage with plus drafted comments; the human engages | Official use-case gallery |
| X Brief | Creators | Daily brief on chosen accounts and topics; never posts | Official marketplace template |
| Competitor Watch, Market Researcher, Stalk Bot | Marketers | Watch sites, pricing, changelogs and positioning; brief only on real changes; Stalk Bot's routines ship disabled | Official marketplace |
| Six-bot marketing pipeline | Small teams | Researcher → product marketer → paused ad shells → landing-page PR → analyst; a project-manager bot only once handoffs hurt | Official guide |
| X growth research loop | Creators | Finds proven posts by search thresholds, builds angles from the owner's material, drafts into a scheduler, human picks; about 69.8M impressions across 3 accounts | Vendor case study; self-reported, cause unproven |
| Publishing through scheduler APIs | Social managers | Postiz or Blotato as MCP: the bot drafts and queues, approval before anything goes live | Vendor pages |
| Portals with no API | Trades, freight, office admin | Signed-in browser on the shared computer; takeover for CAPTCHAs and logins | User reports via roundups |
| Price comparison with a CAPTCHA handoff | Consumers | Hands over for the human check, then resumes and re-ranks | User report |
| Approved shopping | US consumers | A Stripe Link single-use card per approved spend | Press |
| Sign-ups from the bot's inbox | Anyone | The bot's own address receives codes; every send waits on Send | Official help |
| Team knowledge bot in Slack | Teams | Shared skills and files, own Slack app | Official |
| Engineering through Cloud Agents | Eng teams | A manager bot splits work; Cloud Agents open PRs | Product-team podcast; user reports |
| Lead scouting from a services page | Solo consultant | Produced nothing in week one | Paying user's review (1 source) |
| Multi-client agency | Agencies | Clients can't be separated inside one account; separate accounts get separate computers | Unanswered creator thread; FAQ |

### 2.4 What makes it efficient

- **Connectors before clicks.** Structured connectors avoid screenshot round trips; the
  browser is the fallback.
- **Setup never blocks.** The computer sets itself up in the background while the user picks
  a first teammate.
- **Sign in once for every bot,** and take over only for the blocked step.
- **Watching is optional.** Work continues with the viewer closed.
- **A screen per bot** gives parallel work without one VM per bot.
- **A new message redirects the current turn** instead of waiting for it to finish.
- **Drafts as cards** with one-tap Send or Discard, on desktop and phone.
- **Teach → skill → routine.** One demonstration becomes a repeatable job.
- **Event triggers instead of polling.** Routines pause when the owner stops responding.
- **Short status phrases** ("Working on it", "Clicking around") instead of raw tool output.
- **Capture where users already are:** @bot on X, the share sheet, Slack.

### 2.5 Weaknesses

- **Not a security boundary.** Every bot can use every login, file and CLI credential, and
  deleting a bot leaves its sign-ins behind.
- **Usage burn.** A competitor-authored blog reports 42% of a weekly allowance gone on day
  one for a six-bot setup. Cursor's own help warns that an hourly schedule or a busy Slack
  trigger can use a week of usage in a day. Allowances are unpublished and there is no
  per-bot cap.
- **Service stalls and outages.** Browser steps waited 1–3 minutes each and one X post took
  about an hour (forum, 1 source). Users report "computer unreachable" outages lasting days,
  host overload, and webhook routines that kept burning usage while the computer was down.
- **A stuck shared computer takes every bot down** (staff quoted by a third party).
- **Anti-bot walls.** Cloudflare and hCaptcha blocks, silent no-ops after a CAPTCHA, and
  datacenter-IP blocks.
- **Context.** One unbounded thread per bot with no meter and no manual compaction (staff
  quoted by a third party).
- **No model control and no dry run.** Test runs act for real, and approvals expire when
  unattended.
- **X write gap.** The X integration is read-only. Posting needs third-party API schedulers
  or browser automation, which X's rules prohibit.
- **Group chats get noisy and spend usage.** Approval cards don't show in groups.
- **Privacy posture.** Cloud storage is required and computers run only in the US.

---

## 3. OpenAI dots

### 3.1 What it is

dots are always-on, named agents inside ChatGPT, launched at DevDay on 2026-09-29 and running
on GPT-6 Astra. Each dot has its own persistent cloud computer and browser, keeps working with
your devices off, and is reachable in several places:

- The ChatGPT desktop app, web and mobile app (creation on mobile since the 5–9 Oct update;
  mobile web is unsupported).
- Slack and Teams.
- Voice calls that the user starts. SMS is "coming soon".

Plans:

- Pro 100/200/500, which excludes the EEA, UK and Switzerland.
- Business Premium, rolling out worldwide.
- Enterprise, off until an admin enables it.

The first dot is included, and chatting with it does not count against ChatGPT limits. The
first month has extended limits; the allowance after that is unpublished. There is one dot
per person and no dot-to-dot handoff. OpenAI says it envisions teams of dots and specialist
dots, so Hush's multi-bot lead may be temporary.

### 3.2 Features

| Area | Feature | Notes |
|---|---|---|
| Computer | Own cloud computer and browser per dot | Watching does not take control: Take over / Return control. The desktop shell is separate from the shell process; one bug report shows the GUI dead while the shell still worked, with no recovery path. A reviewer saw Rename/Pause/Reboot/Delete; the docs list Pause/Resume/Delete. |
| Sign-in | Private sign-in form | Credentials and 2FA codes go straight to the remote browser, outside the conversation. "Save to Passwords" is optional and each reuse needs confirmation. Nothing is inherited from the personal browser. |
| Blocked sites | Fallback to the user's computer | Runs as a separate local task; the cloud session does not transfer. |
| Local | One connected personal computer | Local files, local skills, local Codex and Work tasks. |
| Plugins | Shared ChatGPT plugins | Per-action permissions (for example, read email but not send). The "4,000+" count is from coverage, not the docs. Pro custom MCP may be read/fetch-only (vendor claim). |
| Channels | ChatGPT, Slack, Teams, voice | Responds only to the owner in Slack by default; adding it to a channel does not start monitoring. Update types can be routed by channel. |
| Schedules | Self-pacing and saved tasks | The dot decides when to pause and wake. Saved recurring tasks hold what, when (time zone and end date), what to notify and where results go, then the dot confirms. A Scheduled view. Event monitoring where the service supports it. |
| Background | Parallel background agents | Visible cloud threads and delegation to ChatGPT Work and Codex. Activity shows progress, files, results and requests for input. Pause stops only the main task. A count of "7 slots" comes from one write-up (1 source). |
| Memory | ChatGPT memory plus private notes | Preferences, decisions and ongoing work. Individual notes cannot be viewed, edited or deleted; deleting the dot is the only reset. |
| Research | Proactive research | Read-only: cannot send, change apps or drive the browser. |
| Rules | Custom Rules, four choices | Act without asking / act when you say so / ask first / hand off to you. Best-effort. |
| Review | Automatic review | Runs before actions that touch accounts or share information. Some steps are always handed back, such as changing a password. |
| Skills | Skills and plugins | Record & Replay and `@skill-creator` are documented ChatGPT-wide, not specifically for dots. |
| Safety | Monitoring and system card | Scope-violation flags rose from 8.6% to 19.7% as chained tasks doubled (secondary reporting of the system card). |
| Admin | Enterprise toggles | Local access, cloud browser and computer, password manager, custom rules; Compliance API. No public dots API. |
| Privacy | Data handling | ChatGPT data controls; no zero data retention or residency during the beta. |

### 3.3 Use cases

| Use case | Who | How it works | Evidence |
|---|---|---|---|
| Offsite planning | Team leads | Tracks decisions, budget and open questions; drafts replies | Official docs |
| Feedback → tested fix → draft PR | Developers | Groups issues, runs a Codex cloud task, opens a draft PR with a demo | Official |
| Rerun research when new data lands | Analysts | Updates analyses and figures | Official launch |
| Proposal upkeep | Sales | Keeps a proposal current; pricing stays behind approval | Official launch |
| Launch keeper | Product marketers | Flags outdated launch copy and prepares revised drafts | Official launch |
| Interview → caption, show notes, clip ideas | Creators | Drafts for review. The fuller "content pack" is a third-party prompt template | Official (narrow) |
| Social posting through a scheduler plugin | Social managers | Postiz, TryPost or Upload-Post via OAuth; drafts run freely, publishing asks first | Vendor docs |
| Missed invoice caught, sent after approval | Freelancers | Proactive research noticed it | Official tester anecdote |
| Morning brief | Professionals | Set up in chat; one test arrived 14 minutes late | User test log (1 source) |
| Inbox money-leak audit | Solo operators | Found an overdue invoice and drafted a follow-up | User report |
| Ads review on a voice call | E-commerce | Signed into an ads account in the browser during a call | User report |
| SEO monitoring (GA4, Search Console) | Agencies | Browser sign-in, crawls, daily Slack report; setup friction was high | Hands-on review |
| Travel disruption watch | Travellers | Noticed a flight delay and suggested rebooking | User report |
| Website and social clip from own files | Creators | With laptop access: deployed a redesign, cut a clip | Hands-on reviews |
| Online errands | Consumers | Mixed results: CAPTCHAs, login loops and checkout checks stopped several | Hands-on reviews |
| Long research swarm | Power users | Primary dot plus parallel sub-agents for 3 days | Single write-up (1 source) |
| Specialist dots | Enterprises | Own identity and access for procurement, invoices, email marketing, support | Official (pilots) |

### 3.4 What makes it efficient

- **Chatting doesn't count against limits,** so people talk to it freely.
- **Quick guided setup:** name, look and optional plugins. Reviewers report about 5–10
  minutes, and you can talk while it gathers context.
- **Self-pacing.** No cron to write for follow-ups.
- **Parallel background agents** keep the main chat responsive.
- **Delegation.** Code goes to Codex and local work to the connected computer.
- **A private sign-in form** instead of a full takeover; sessions persist.
- **A fallback ladder:** cloud browser, then the user's computer, then takeover.
- **Routing.** Progress stays in ChatGPT and decisions go to Slack.
- **One identity across channels.** A voice call can start long-running work that continues
  after hang-up.
- **Confirm what you saved.** The dot restates a schedule's instruction, timing and
  destination.

### 3.5 Weaknesses

- **Approvals hidden in delegated and local tasks.** One deletion stalled about 16 minutes
  before approval (GitHub issue); a later comment says input requests were not consistently
  surfaced.
- **Schedule reliability.** Runs came late, and a missed one-time task showed "Completed"
  (1 source).
- **Confirmation gaps.** A deletion and a send went through without confirmation despite
  rules asking for it.
- **Lost state.** Apps and logins disappeared from the cloud computer (cause unknown).
- **A dead GUI.** The desktop became unavailable with no recovery path.
- **Opaque memory, context drift, hard-to-find schedule controls.** Pause and Stop confusion,
  including an orphaned turn.
- **Slowness and silent progress.** Only "thinking" is shown. One dot reported "in progress"
  on work that had stopped.
- **CAPTCHAs and cloud-browser blocks.** Credential-observation stays blocked after a manual
  sign-in.
- **Cost opacity and access limits.** Pro-only regions; one dot per person.
- **No native social publishing.** Posting needs third-party schedulers.

---

## 4. Use-case catalogue

"Hush today": **yes** means it works now. **partly** means it can be done with limits.
**no** means it cannot be done. Roadmap ids point to §9.

### Founders and executives

| Use case | Seen in | Hush today | What's missing |
|---|---|---|---|
| Daily or weekly brief across inbox, calendar, channels | Grok, dots | partly: chief_of_staff skill plus a once-a-day schedule. Webmail is hands-off for unattended clicks; no Gmail API connector; the workspace mailbox is read-only | Routines from chat (W2-02); mail drafts (W3-09); owner-inbox connector (not planned; D12) |
| Missed invoice, money-leak audit | dots | partly: reads the workspace mailbox only | Mail drafts (W3-09) |
| Meeting prep briefs | Grok | partly: research through the computer | web_fetch (W1-09) |
| Price, fare or page watch with alerts | Grok, dots | partly: once a day, screenshot loop | Watches (W2-02), page text (W3-05) |
| Errands in signed-in portals (permits, bookings, freight) | Grok, dots | partly: attended works; unattended works on portals outside the gate | Approvals that park (W2-09), teach from takeover (W3-05) |
| Chief-of-staff bot that drives other bots | Grok | no | Non-blocking delegate and Activity (W3-07) |
| Shopping with an approved card | Grok | no: cards exist, but nothing can spend them | Owner completes checkout (dropped, §9.6) |

### Creators and social growth

| Use case | Seen in | Hush today | What's missing |
|---|---|---|---|
| Breakout-post research and angles | Grok users | partly: the X skill drafts; no X search | Worth-engaging digest (W2-04), results loop (W2-05) |
| Posts worth replying to, with drafted replies | Grok gallery | no | Engagement desk (W2-04) |
| Mentions and comments as drafted replies | Grok (reads mentions); dots via vendor MCP | no: Reddit comment handoffs only | Engagement desk (W2-04) |
| Scheduled publishing across networks | Grok, dots via schedulers | partly: X and LinkedIn APIs, Reddit handoff | Bluesky and Threads (W3-01); Instagram, YouTube, TikTok (W4-01) |
| Carousels, Reels, Shorts, TikTok | via plugins | no: text only | Media (W3-02), APIs (W4-01) |
| Interview or episode → content pack | dots (narrow), Grok Clip Bot | no: 16 KB text attachments | Repurpose (W4-06), files (W3-03) |
| Weekly what-worked review | Grok users (self-built) | partly: site Search and Traffic only | Results loop (W2-05) |
| Follower tracking | none native | no | account.snapshot (W2-05) |
| Capture a task from a social post | Grok (@bot) | no | Not planned (D12) |

### Marketers (the CMO bot)

| Use case | Seen in | Hush today | What's missing |
|---|---|---|---|
| URL in, brief and plan out | Okara, Grok templates | yes: crawl, brief, plan; setup intent (in flight) | Fill every page at onboarding (W2-06) |
| Daily drafts in an approval feed | Okara, Grok Social Media Manager | yes: Feed with real-post previews | Approve the week (W2-07) |
| Capped autopilot posting | not native in either rival | yes: X and CMS mandates | Rules registry (W2-03) |
| Launch keeper (flag stale assets) | dots official | partly: site content fingerprint (in flight) | Launch watch (W2-11) |
| Competitor watch | Grok templates | no | Competitor watch (W2-11) |
| Technical SEO fixes as PRs | Okara, Grok Website Ops | yes (in flight): static HTML routine fixes | Framework sites via the coding engine (W3-08) |
| AI-answer visibility | Grok template, Jasper, Peec | partly: readiness checklist | GEO sweep (W4-03) |
| Reddit community answers | Okara (copy-paste) | yes: handoff with receipts, limits in code | Age and karma gate in code (W2-03) |
| Paid-media watch | Grok templates | no | Owner decision (D10) |
| Influencer shortlist and outreach | Okara | partly: planning only | Mail drafts (W3-09) |
| UGC and short video | Okara, Grok Clip Bot | partly: scripts only | Media (W3-02), APIs (W4-01) |

### Sales, operations, engineering, teams

| Use case | Seen in | Hush today | What's missing |
|---|---|---|---|
| Overnight account research and drafted outreach | Grok official | partly: sales_outbound skill; no CRM connector; read-only mail | web_fetch (W1-09), mail drafts (W3-09) |
| Recruiting shortlist | Grok official | partly: talent_scout skill | web_fetch (W1-09) |
| Expense reconciliation | Grok official | partly: expense_manager skill, no file upload | Files (W3-03) |
| Bug reproduction and fix PRs | Grok, dots | partly: computer plus coding engine (in flight, not wired) | W1-11, W3-08 |
| Team bot in Slack | Grok | no | MCP surface (W4-04); Slack presence (D12) |
| Separate brands or clients | none in one account | partly: API connections per bot, but one browser cookie jar | Browser identities (W4-02) |
| Bulk download of purchased files | dots | partly: no way to get files off the computer | Files (W3-03) |

---

## 5. Social growth on the bot computer

The owner's goal: users log into their social accounts on the bot computer and the bot grows
them. In 2026, platforms reserve a small set of actions for humans. The design below lets the
bot do everything else, publishes anything unattended through official APIs, and has the owner
perform the reserved actions in one fast pass.

### 5.1 What changed on the platforms

- **X developer guidelines:**
  - Browser automation and scraping outside the API are grounds for permanent suspension.
  - Automated likes and keyword-triggered replies are not allowed, and automated replies need
    the user to engage first.
  - Apps that post AI-generated replies need prior approval from X.
  - Mostly-automated accounts must carry the Automated label and name a human operator.
- **X API changes.**
  - Since 2026-02-23, self-serve programmatic replies are allowed only when the author
    mentioned or quoted the account.
  - Since April 2026, likes, follows and quote-posts are no longer available on self-serve
    tiers.
  - Secondary sources report 2026 waves of suspensions of AI reply accounts (unverified
    here).
- **LinkedIn User Agreement 8.2** (effective 2025-11-03) bans bots and unauthorised
  automation that access the service, add contacts, message, or create, comment on, like or
  share posts. Scraping is banned too. Section 3.6 expects members to review AI output before
  sharing it.
- **Meta's spam policy** bans very high-frequency activity, manual or automated, and trading
  in engagement. No thresholds are published.
- **YouTube and TikTok** punish fake engagement. YouTube's terms bar automated access without
  written permission.
- **Reddit** requires approval before API access (Responsible Builder Policy; the official
  page returned 403, so this rests on secondary quotes). An experiment that seeded bot
  activity saw all four of its communities removed.

### 5.2 Platform by platform

| Platform | Official API | Logged-in browser: what the rules allow | Legitimate growth activities | Risks |
|---|---|---|---|---|
| X | Post $0.015; post with a URL $0.20 (bare domains may also count, untested). Summoned replies only ($0.01), up to 200 POSTs per 15 min per user. Likes, follows and quotes are gone from self-serve. Reads: see §5.5 | The owner using their own session is fine. A bot driving x.com, posting or reading included, is the pattern the guidelines name for permanent suspension | Steady original posts through the API; threads; replies and quotes typed and sent by the owner; search and own-post analytics | Duplicate-content flags; enforcement on AI replies; link posts cost 13× more |
| LinkedIn | `w_member_social` (post, comment, like as the member). `r_member_social` restricted; company pages need Community Management approval. Posts are created as published, so scheduling stays in the app. Tokens last 60 days | Owner use only. 8.2 bans bot posting, commenting, messaging and connection requests. Share-offsite takes a URL only and cannot prefill text | One reviewed post a day through the API; document carousels; comments and DMs written by the owner | Automated comments hidden or restricted (secondary); tool enforcement |
| Instagram | Professional accounts: 100 API posts per 24 h (the carousel section says 50; check `content_publishing_limit`). Reels, carousels up to 10, Stories, trial Reels. Needs public media URLs. Comment moderation; one private reply per comment within 7 days | Meta's spam rules plus the terms on automated access (secondary quote) | Reels and carousels through the API; replies to commenters; trial Reels to non-followers | App Review; no published thresholds |
| Facebook Pages | `pages_manage_posts`, scheduling 10 min to 30 days ahead; personal profiles can't be scheduled | Meta spam policy | Page posts through the API | App Review |
| Threads | 250 posts, 1,000 replies, 100 deletes per 24 h (`threads_publishing_limit`). Reply management, insights. Keyword search 2,200 per 24 h; public posts need `threads_keyword_search` approval | Meta spam policy | Posts and replies (replying tracks with +42% engagement, correlational) | App Review |
| TikTok | Content Posting API. Unaudited clients post private-only. Direct Post about 15 per creator per day across apps. Required UX: preview, privacy picked by the user with no default, interactions off by default, commercial-content toggle, explicit consent, no added watermark | Integrity rules ban manipulation (official page not fetched) | Owner-consented posts through the API with AI disclosure | Audit gate; never autopilot |
| YouTube | `videos.insert` 100 per day per Google Cloud project, so a hosted Hush shares it across all owners; comments API | The terms bar automated access without permission; fake-engagement policy | Shorts uploads through the API; replies to commenters | Quota per project |
| Reddit | Data API needs approval | Human votes only; automated commenting gets accounts banned | Value-first answers posted by hand with disclosure (Hush's handoff today) | Bans; datacenter blocks |
| Bluesky | Open AT Protocol. `createSession` 30 per 5 min and 300 per day (cache sessions); writes 5,000 points per hour | Open; bot etiquette says label automated accounts and answer only people who opt in (secondary) | Posts through the API; replies to people who engaged | Low reply lift (+5%) |
| Mastodon | Open API; instance rules vary (not researched here) | Instance rules | Posts through the API | Varies |
| Hacker News | No posting API | Human only | Coach-only drafts; owner posts | Flagging |

Growth evidence worth designing around. All of it is observational and from Buffer's own users:

- **Consistency.** Accounts active in 20 or more of 26 weeks get about 450% more engagement
  per post than those active 4 weeks or fewer. Buffer's 2026 report describes a "no-post
  penalty", while its creator playbook says a single off week won't undo momentum.
- **Replying.** Within an account, replying tracks with about +42% engagement on Threads, +30%
  on LinkedIn, +21% on Instagram, +9% on Facebook, +8% on X and +5% on Bluesky.
- **Format.**
  - LinkedIn carousels: about 21.8% median engagement against 3.2% for text.
  - Threads video: about 5.6% against 2.8% for text.
  - On X, text does best.
  - Link posts trail everywhere.

### 5.3 What Hush does today

- **The hands-off gate.** In scheduled and Auto-approve runs, the VM refuses clicks, typing
  and most keys on 25 social, mail and ads hosts (`infra/computer/control.py:166-183`,
  `1107-1126`). The prompt bans browser likes, follows, replies and messages everywhere
  (`packages/core/src/instructions.ts:14-16`).
- **The gate has holes:**
  - An unattended run can open a new tab and type any URL.
  - The unattended shell can read the Chromium profiles, which use `--password-store=basic`.
  - Some publish-capable catalog apps are not gated: Buffer, HubSpot, Slack.
  - Daytona machines run an image with no gate.
  - Auto approve may act on older images.
- **API publishing.** X (posts and threads up to 6, delete, metrics) and LinkedIn member
  posts, with an `x_posts` autopilot mandate. Defaults: 2 a day, a 3-hour gap, a 2-hour hold,
  quiet hours 21:00–08:00 and a $5 per 30 days fee cap (`packages/contracts/src/autopilot.ts:36-58`).
- **The handoff path is already shipped.** It opens a prefilled `x.com/intent/post` or Reddit
  submit page on the owner's device, copies the text, and records "I posted it" with the URL
  (`apps/web/src/lib/post-intents.ts:53-104`, `apps/web/src/FeedPost.tsx:437-486`).
- **In flight: attended browser posting.** The bot itself posts one plain-text X or LinkedIn
  post from the signed-in bot browser (`packages/core/src/marketing-tool.ts:15-41`,
  `packages/core/src/item-tools.ts:519-575`). The same diff deletes the contract comment that
  social posts never use the bot's browser (`packages/contracts/src/marketing-items.ts:113`).
  This should not land as written (W1-02).
- **Through your Mac** routes a bot's browser through the owner's residential IP and fails
  closed when the Mac sleeps.

### 5.4 Recommended design: API first; the bot prepares, you press Post

**Principles**

1. Anything that can run unattended goes through an official API, behind the owner's
   consent, caps per account, holds and receipts.
2. Actions the platforms reserve for humans are performed by the human, in a fast
   **posting session** on the bot computer that the bot fully prepares: posting, replying,
   commenting, quoting, and messaging someone who engaged first.
3. The bot never clicks submit or engagement controls on a gated host, attended or not. This
   is enforced in the VM, not the prompt.
4. Nothing evades detection: no fingerprint variation, no per-identity egress, no CAPTCHA
   solving. Through your Mac exists so the owner's own sessions behave consistently, never to
   get around platform checks, and the product copy must say so.

**Lanes**

| Lane | Who acts | What runs here | Enforcement |
|---|---|---|---|
| API publish | Hush, unattended | Original posts on X (mandate), LinkedIn (owner-reviewed, scheduled through the API), Threads, Bluesky, later Instagram, Facebook Pages, YouTube, TikTok (each post consented). X replies only to posts that summoned the account, and only once X approves an AI-reply app | Platform rules registry (W2-03): ceilings per destination account, live quota probes, fee cap, breakers, receipts |
| Owner-submit session | The owner presses Post; the bot prepares | Replies, comments, quotes, posts on LinkedIn without an approved app, Reddit, and anything on networks without an adapter | The bot opens a server-built composer URL from an allowlist (or stages text on the bot's clipboard where no intent exists) and hands control to the owner. The VM refuses bot clicks on submit and engagement controls but lets owner input through (the API already marks owner input; `control.py` must honour it) |
| Read | Hush | The owner's own analytics, mentions and comments through APIs; attended reading of signed-in pages while the owner watches | No unattended scraping of X, LinkedIn or YouTube; fetched text never stored or logged |
| Never | Nobody | Automated likes, follows, unfollows, reposts; unsolicited or bulk DMs; keyword auto-replies; identical posts across accounts; buying engagement; CAPTCHA solving; anti-detect identities | Registry "never" list, the gate, lint |

**A posting session, step by step**

1. The owner signs in once on the bot computer (private sign-in, shared by every bot) or
   connects the API.
2. Slots and the engagement desk fill the Feed. API-lane items publish at their slot times
   under the mandate.
3. Owner-submit items gather into one Feed card, for example "Posting session · 6 ready ·
   about 4 min". It opens only on the desktop app.
4. For each item, the bot opens the prepared composer on its own screen (for example
   `x.com/intent/post?in_reply_to=…` with the approved text) and passes control. The owner
   reads it, edits if needed, and presses Post. "Next" opens the following item.
5. The receipt comes from the tab's resulting URL, or from "I posted it". Liveness is checked
   at 1, 7 and 30 days.
6. If a site shows an account warning, the safety sentinel (W2-10) stops every bot on that
   account for 24 hours. There are no retries and no egress switch.

**Consent:** the owner turns posting sessions on per network. The sheet says in one line that
Hush prepares and the owner posts, and it shows the ceilings and the platform obligations.

**Default ceilings (proposed; the owner may lower them, never raise past the registry)**

| Platform | Posts a day | Replies or comments a day | API hard cap, for reference |
|---|---|---|---|
| X | 3 (autopilot default 2) | 10, owner-sent | 200 POSTs per 15 min per user |
| LinkedIn | 1 | 5, owner-sent | none published |
| Threads | 3 | 20 | 250 posts, 1,000 replies per 24 h |
| Instagram | 2 | 20 comment replies | 100 posts per 24 h |
| TikTok | 2, never autopilot | — | about 15 Direct Posts per creator per day |
| YouTube | 1 upload | — | 100 uploads per day per project |
| Bluesky | 5 | 20 | 5,000 write points per hour |
| Reddit | 2, at most 1 per subreddit, owner-posted | 2 | API approval required |

**Counting per account, not per bot.** Connections are per bot, so two bots can hold the same
X account. Caps key on owner + provider + a SHA-256 of the provider account id (precedent:
`AgentMailBinding` in `packages/db/prisma/schema.prisma`), never on a handle. They are taken
under an owner-scoped lock.

### 5.5 Money and data notes for X

- Code assumes $0.005 per read (`packages/contracts/src/x-thread.ts:17-22`, marked as an
  assumption).
- X lists "Owned Reads" at $0.001 for user-owned endpoints (own posts, mentions, followers).
  One verifier found this applies only when the authenticated user owns the developer app. On
  an operator-registered app, which is what a hosted Hush uses, a post read is $0.005 and a
  user read $0.010. The two verification passes disagreed on scope, so confirm it before
  shipping any owned-metrics feature (D3).
- 100 reads a day at $0.005 is about $15 a month, three times the default fee cap.
- A reply in a thread that contains a link is still billed as a link post. "Link in first
  reply" saves nothing; keeping links out of X posts does.

---

## 6. Capability matrix: Hush today vs Grok Bot vs dots

This applies every verification correction: refuted rows are removed, corrected rows are
fixed, and unconfirmed facts are marked. "Hush today" means shipped `dev` unless marked
(in flight).

### Computer and browser

| Capability | Grok Bot | dots | Hush today | Status |
|---|---|---|---|---|
| Persistent cloud computer | One microVM per account, US-only, Cursor-hosted | One per dot; lost-state reports (cause unknown) | One E2B or Daytona machine per owner, 4 vCPU / 8 GiB; E2B pause/resume about 1 s; 30-min idle stop; provider-neutral | parity |
| Parallel bots on screens | A screen per bot, one task per bot | One dot plus background agents | Up to 20 screens. The in-flight owner-wide exclusive lock serialises every bot's computer calls, boots included, and the owner's Take over and input routes wait behind it (`packages/core/src/computer-signin.ts:47-64`, `apps/api/src/router.ts:1006,1024,1051`) | parity, regressing in flight |
| Live viewer | noVNC (Hush inspection) | Small viewer, reported as hard to use | Changed-region frames (92.8% less bandwidth than the old stream), click halo drawn on the client | ahead |
| Take over | Take over / I'm done, also on the phone | Take over / Return control | Take over / Return control, Shift+Esc. No drag, press-and-hold or paste; no phone | behind |
| Perception | Connectors preferred | Plugins | Screenshot-only PNG at 1280 px; one HTTP call plus one DB event per action; screenshots stay in context for the run (earlier runs' screenshots are not resent) | behind |
| Web read without the computer | Public X reads with no account | Read-only proactive research | None for general bots; SafeFetch exists but serves CMO and SEO only | missing |
| Egress | Route through desktop, or shared static IPs | Falls back to the user's computer (session doesn't transfer) | Dedicated static egress or per-bot Through your Mac, failing closed | ahead |
| Act on the owner's own machine | Ask / Always / Never | One connected computer | Fake provider only; macOS host unbuilt | behind |
| Human checks | Bot should pause and hand over | Hand back; failed a puzzle CAPTCHA | Detected in code; the harness forces ask_owner (at most 2 per run). Not live on v0.0.6 machines, and `handle_act` doesn't refuse by itself | ahead once v0.0.7 ships |
| Computer lifecycle | Update and Reset in Settings; Recover from the error state | Pause/Resume/Delete (Reboot seen by a reviewer) | Automatic only. Boot progress never reported; E2B session not extended by activity; no restart, reset or sign-out-all | behind |

### Sign-in and account safety

| Capability | Grok Bot | dots | Hush today | Status |
|---|---|---|---|---|
| Sign in once, all bots reuse | Shared sessions | Sessions persist; saved login reuse confirmed each time | Cookie bridge across screens; private sign-in hold across all bots (in flight; no expiry) | parity |
| Credential aids | Masked write-only secrets that fill pages; hardware keys; no passkeys; 1Password (unverified) | Private form straight to the remote browser | Owner retypes by hand. The password manager is disabled on purpose so no password stays on a disk the bot can read | behind |
| Unattended writes to social and mail | Model Auto Review; unattended approvals expire | Auto-review and best-effort rules; unconfirmed sends reported | VM gate on 25 hosts. Not yet a hard stop: shell can read profiles; Buffer, HubSpot and Slack not gated; typed URLs in a new tab pass; Daytona has no gate | ahead in design, holes to close |
| Writes while attended | Rules plus model review | Auto-review | Prompt only | behind |
| Separate brands or clients | Not inside one account; several labelled accounts per connector | One dot | API connections per bot; one browser cookie jar per owner | parity |
| Prompt injection | Reduced, not solved | Reduced, not solved | Unattended input gated in the VM; shell gap open; attended runs guarded by prompt only | parity |

### Automation and control

| Capability | Grok Bot | dots | Hush today | Status |
|---|---|---|---|---|
| Schedules | 50 per bot, at least 5 min apart, created in chat | Self-paced plus saved schedules, confirmed in chat | 10 per bot, at most once a day; only the CMO plan card can create schedules from chat | behind |
| Event triggers | Slack, GitHub, Linear, Sentry, PagerDuty, email, webhook | Where the service supports it | None for general bots | missing |
| Skills | Shared skills; teach by demonstration | Skills (Record & Replay is ChatGPT-wide) | 21 fixed catalog skills (11 general, 10 CMO); no owner skills | missing |
| Steering mid-run | Message takes priority | Keep chatting | Send disabled; Stop only (Stop does cancel delegated children) | behind |
| Background work | Bot-to-bot messages, groups, Cloud Agents | Parallel agents, Activity view | 20 sub tasks per bot; delegate blocks the parent; durable coding tasks (in flight) | behind |
| Approvals | Allow once / Always / Deny; model review; unattended expire after about 10 min | Four rule choices; automatic review | Ask first or Auto approve per bot (Auto approve silently makes runs unattended); Rules are prompt-only; CMO grants and mandates enforced in code | parity |

### Attention, mobile, navigation

| Capability | Grok Bot | dots | Hush today | Status |
|---|---|---|---|---|
| One place for pending decisions | Sidebar states, dock badge | Activity (reported as unreliable) | Dashboard "Needs attention" filter across bots and the pet bell; no sign-in holds, schedule outcomes or inline actions; shows only when no bot is selected | behind |
| Desktop notifications | Per-bot toggle | Routing by update type | CMO only, while the window is open and unfocused; no badge | behind |
| Phone | iOS and Android apps: approve, take over, drafts | ChatGPT mobile; voice calls; push undocumented | The web UI loads in a phone browser; no PWA, push or touch takeover | behind |
| Voice | Dictation, voice chat, memos | Calls | On-device dictation and voice chat, 60-s sessions, no fallback | parity |
| Command palette | Cmd+K search (cross-chat still rolling out) | — | Navigation plus New bot and Open computer; no message search (page search exists in Spaces) | behind |

### Memory, context, cost, model

| Capability | Grok Bot | dots | Hush today | Status |
|---|---|---|---|---|
| Memory | Per-bot memory, not authoritative, no control | Notes you can't see or edit | Editable Spaces; Voice learns from edits; note_keeper Notes space | ahead |
| Context and cost visibility | No meter; spend limit not a hard stop mid-run | "No usage breakdown" | Context ring; steps and tokens stored but shown only on workflow cards; full chat text resent each run (schedules can start fresh) | parity |
| Model choice | No picker | GPT-6 Astra only | Model and effort per bot and schedule | ahead |
| Pricing clarity | Weekly pool, unpublished | Allowance after month one unpublished | Flat plans by bot count | ahead |

### Bots, templates, files

| Capability | Grok Bot | dots | Hush today | Status |
|---|---|---|---|---|
| Bot creation | New bot, profile; dr eggbot | Guided setup | Chat-native identity card and type question; CMO URL research card | parity |
| Bot management | Edit, duplicate, pin, hide, delete | Rename, restyle, delete | Rename only; Mark as unread built but not wired | behind |
| Templates | Marketplace (about 66 unique across two lists), share links | None official | CMO only | behind |
| Multi-bot | Groups of 2–6, handoffs | One dot | Many bots and sub tasks, no groups | parity |
| Files | 6 attachments up to 25 MB / 200 MB; result cards | Activity files | Text attachments up to 16 KB; nothing out | behind |
| Bot-owned email | Own address, Send on every message | — | Workspace mailbox, read-only | behind |
| Payments | Single-use card per approved spend | "Don't really work yet" | Cards can't be spent (by design for now) | behind |

### Social and CMO

| Capability | Grok Bot | dots | Hush today | Status |
|---|---|---|---|---|
| Publishing to X | Read-only; third-party schedulers | Scheduler plugins | Native API: posts and threads, delete, metrics, autopilot mandate | ahead |
| Publishing to LinkedIn | Drafts only | Scheduler plugins | Native member posts, a tap per post; no take-down; metrics return null; 60-day token | ahead |
| Instagram, Threads, TikTok, YouTube, Facebook, Bluesky | Through Postiz or Composio | Through Postiz or Upload-Post | None; a plan that picks them schedules nothing | missing |
| Media in posts | 200 MB video attachments; Clip Bot | Plugins | Text only | missing |
| Capped autopilot | None | None | X and CMS mandates with caps, holds, quiet hours, fee cap, breakers | ahead |
| Draft quality checks | Skills guidance | Brand skills | Lint, critic, duplicate guard, sensitive screen | ahead |
| Voice learning | — | — | Every edit becomes a dated Voice line | ahead |
| Post approvals | Cards; unattended approvals expire after about 10 min | Activity | Feed with previews; no batch; posts expire after 3 days | ahead |
| Inbound replies | Mentions readable; humans reply | Vendor MCP | No inbound scan; Reddit comment and reply handoffs exist | missing |
| Listening and engagement digest | Analytic X search; Compelling Events Monitor; X Brief | Read-only research | Reddit watchlist only | behind |
| Per-post metrics | Self-built | Through plugins | API metrics only for X posts autopilot sent; articles get GSC and GA4 by URL; UTM never applied | behind |
| Growth loop and followers | Self-built | None native | None; Experiments unused; no Results view | behind |
| Competitor tracking | Competitor Watch, Market Researcher, Stalk Bot | Prompt templates | None | behind |
| SEO fixes shipped | Website Ops PRs | Codex PRs | Repo SEO lifecycle through to verified live (in flight); routine fixes only for static HTML | ahead |
| AI-answer visibility | Template | — | Checklist | behind |
| Paid media | Ad Spend Watch, Paid Media Report Desk | — | None | missing |
| Open surface (MCP, Slack) | Team Bots in Slack, MCP | Slack, Teams | None | missing |

### Privacy

| Capability | Grok Bot | dots | Hush today | Status |
|---|---|---|---|---|
| Privacy posture | Cloud storage required; US computers | Staff review possible; no zero retention or residency in the beta | No PII, no telemetry, opaque ids in logs. Inference goes through a hosted gateway and the sandbox provider can read the machine | ahead, with qualifier |

---

## 7. The CMO bot at its best

### 7.1 Where the template stands

**Shipped:**

- 14 fixed Space pages and 11 playbooks.
- Five staggered daily slots, offset 0–19 minutes per owner: Measure 07:00, Search 07:30,
  Communities 08:00, Social 08:30, Content Tue/Thu/Sat 09:00.
- A ledger with a state machine and receipts.
- Code limits: X 3 a day, LinkedIn 1, Reddit 2 with 1 per subreddit, articles 1.
- Lint and critic, the Feed, and the Voice page.
- Autopilot for X posts and live CMS articles.
- Connections for X, LinkedIn, GSC, GA4, GitHub, WordPress, WordPress.com, Webflow, Ghost
  and PageSpeed.
- Jobs for site snapshots, item measurement, HN points, delivery, analytics and vitals.

**In flight:** setup intent and the Review/Autopilot choice, work pause, zero-token "Nothing
due", the repository SEO lifecycle, the coding engine, the private sign-in hold, scheduled app
requests, the worker runtime, and bot-presses-Post browser posting (to be replaced).

**What a founder still does by hand:**

- Hand-edits the Watchlist, Search, Competitors and Sender sections.
- Allows, renews and first-posts each autopilot channel.
- Taps every LinkedIn post.
- Posts every Reddit item and pastes back the URL.
- Applies every non-static site fix.
- Does everything on visual networks, and every reply.
- Supplies LinkedIn and Reddit numbers.
- Keeps the desktop app open to hear about any of it.

### 7.2 Changes to the template

| Change | Why | Roadmap |
|---|---|---|
| Onboarding proposes goal, networks, keywords, subreddits and competitors as chips in one question card, with Connect rows inline | Skills sit idle until pages are hand-edited | W2-06 |
| Plan cards show unsupported networks as "Not yet" instead of dropping them; recurring by default when channels are chosen | Silent no-ops | W1-10 |
| Measure runs as code (no model); Content stops booting the computer | A daily model run for housekeeping; three computer boots a week for nothing | W1-10 |
| UTM tags on owner-site links at proposal time, so the owner approves the tagged link | The per-item GA4 filter never matches today | W1-10 |
| Own-account numbers, follower snapshot, weekly Results card, Experiments actually used, top and bottom performers in the digest | Nothing measured feeds the next plan | W2-05 |
| A Conversations section: inbound mentions and comments plus up to 5 "worth engaging" posts a day, all sent by the owner | Replying is the strongest compliant lever | W2-04 |
| Approve the week, Away mode, connection-health warnings | One review a week instead of one tap per post; a travelling founder loses nothing | W2-07 |
| Platform rules registry; caps per account; Reddit age and karma gate in code | Rules are scattered and partly prompt-only | W2-03 |
| Posting sessions replace bot-presses-Post | Platform rules | W1-02, W2-04 |
| Competitor and launch watch with exception-only alerts | Parity with Grok's Competitor Watch; Hush links changes to drafted posts at no model cost | W2-11 |
| Bluesky and Threads; then media; then Instagram, YouTube, TikTok | Visual and newer networks | W3-01, W3-02, W4-01 |
| Site fixes that ship: `updateMeta` for posts Hush published on WordPress (plugin) and Ghost; framework SEO through the coding engine with a real build | Every non-static fix is a handoff | W3-08 |
| Repurpose skill: one long-form source becomes a multi-channel batch | Founders' best raw material can't get in | W4-06 |
| GEO sweep with variance, labelled as model-API samples | Readiness checklist only | W4-03 |
| Fix stale copy: the site_fixes description; "up to three channels" (plans allow 8); "Autopilot on" shown with no publishing mandate | Contradictions | W1-10 |

Keep the single CMO bot with slots rather than a group of specialist bots. Grok users report
that groups are noisy and spend usage, and approval cards don't appear in Grok groups (D14).

### 7.3 How a founder should use it

Items marked † depend on roadmap work; everything else works now or in landing in-flight work.

**Day 0, about 15 minutes**

1. Create the CMO, paste the site URL, choose **Prepare for review**.
2. Confirm the proposed goal, networks, keywords, subreddits and competitors (†W2-06; today,
   edit those pages by hand).
3. Connect X, LinkedIn and the blog CMS from the inline rows. Turn on Through your Mac only if
   sites challenge the datacenter IP.
4. Turn notifications on.
5. Keep the chat on **Ask first**. Auto approve makes runs unattended, and the social-site
   gate then blocks the attended work you want.

**Week 1:** review everything. Edit freely, because every edit teaches Voice. Post Reddit
answers from the handoff and paste the URL back.

**From week 2:** after 10 unedited approvals, allow X autopilot (2 a day, 3-hour gap, quiet
nights). Keep LinkedIn on a weekly batch approval (†W2-07). LinkedIn's rules require a human
review, and the batch shows every post in full.

**A week on autopilot**

| When | What the CMO does | What you do |
|---|---|---|
| Mon 07:00–09:00 | Measure writes last week's Results card (†W2-05). Search refreshes rankings and readiness. Social drafts the week. | Read the Results card (3 numbers, one next test). Approve the week in one pass (†W2-07). About 15 min. |
| Daily 07:00–09:00 | Communities picks threads worth answering. The engagement desk drafts replies to mentions and comments (†W2-04). X autopilot posts at slot times. | One notification: "4 need you". Open the posting session and send 3–5 replies plus one Reddit answer. About 5–10 min. |
| Tue, Thu, Sat 09:00 | Content drafts an article and publishes it to the CMS under its mandate after a 4-hour hold. | Nothing, or Stop from Going out. |
| Weekly | Competitor watch flags pricing and launch changes (†W2-11). SEO prepares up to 5 static fixes as draft PRs (in flight). | Merge the SEO PR; skim competitor changes. |
| Monthly | Warns 7 days before the autopilot mandate or LinkedIn token lapses (†W2-07; a 3-day mandate notice exists today). | Renew; reconnect LinkedIn. |

Target: under 2 hours a month of owner time for steady posting, replies and SEO upkeep, with
every public action either sent by the owner or under a capped API mandate.

---

## 8. Efficiency: latency and friction fixes

The audit's conclusion matches the outside evidence: speed comes from round trips and model
steps, not pixels.

- One computer-use benchmark (cua-speedrun) found agent time was about 85% of task time in one
  configuration.
- Batching actions cut a task from 183 s to 127 s at the same score.
- Faster environment I/O did not always help: one model took more steps and got slower.

Each round trip from the owner to the API region costs about 220 ms warm (2026-10-10
measurement).

### 8.1 Latency

| Problem | Where | Fix | Id |
|---|---|---|---|
| Launch: `auth.me` → `bots.list` → Home lists bots again with previews and status | `apps/web/src/App.tsx:184-200`, `apps/web/src/screens/Home.tsx:726-780` | `workspace.bootstrap` RPC; Home reuses App's bots | W1-07 |
| Composer says "No model connected" until status returns | `apps/web/src/WorkspaceStage.tsx:391`, `apps/web/src/MessageComposer.tsx:75-86` | Cached last status per device; failures shown inline | W1-07 |
| `chat.get` returns the whole history and renders it unwindowed | `packages/core/src/chat.ts:240-256`, `packages/db/src/repos.ts:1083-1089`, `apps/web/src/ChatThread.tsx:332` | Page 100 with load-older; `content-visibility` on older rows; pending-card detection stays server-side (`packages/core/src/app-answer.ts:163-169`) | W1-07 |
| First open of a bot: `chat.get` then `computer.status` with backoff; starter chips flash | `apps/web/src/lib/workspace/chat-session.ts:10,244-265`, `apps/web/src/WorkspaceStage.tsx:354-366` | Computer snapshot inside `chat.get`; skeleton; prefetch pinned and 3 recent chats | W1-07 |
| Teams: `teams.list` then `teams.get`, remounted on every visit | `apps/web/src/TeamView.tsx:74,107`, `apps/web/src/screens/Home.tsx:2220-2222` | Parallel; stays mounted | W1-07 |
| About 15 sequential repository reads before the first model call | `packages/core/src/executor.ts:289-451,1467-1568` | Parallel reads | W1-08 |
| Every screenshot in a run stays in context | `packages/adapters/src/model-runtime.ts:52-65,186-203` | `prepareStep` keeps the last 2 images | W1-08 |
| PNG observations | `infra/computer/control.py:831-833` | JPEG at about q75 | W1-08 |
| Unstable prompt prefix | `packages/core/src/instructions.ts` | Static first, volatile last (digest, rules, time) | W1-08 |
| One HTTP call and one DB event per computer action | `packages/core/src/computer-tools.ts:338-364`, `packages/core/src/executor.ts:532-537` | One `/v1/act` per batch with a takeover fence in the VM | W2-12 |
| About 3 DB reads per viewer frame | `apps/api/src/app.ts:481-503,685-736` | Short-TTL auth cache per stream | W2-12 |
| Owner-wide exclusive lock around every computer call and boot (in flight) | `packages/core/src/computer-signin.ts:47-64`, `packages/core/src/executor.ts:681-716,1177-1180` | Shared/exclusive lock; boots outside | W1-04 |
| E2B pauses an in-use machine 30 min after connect | `packages/adapters/src/e2b-computer.ts:115,437-446`, `packages/core/src/computer-boot.ts:139-150` | Extend on activity | W1-05 |
| Home boots the focused bot's computer on every visit | `apps/web/src/screens/Home.tsx:854-886` | Boot on intent | W1-05 |
| Pet polls every 5 s (2 s while a reply runs) | `apps/web/src/lib/pet.ts:7-10`, `apps/web/src/Pet.tsx:165-230` | Subscribe to the account stream | W1-06 |
| Coding card polls every 2.5 s or 10 s although `coding.changed` exists | `apps/web/src/CodingWorkflow.tsx:285-296`, `packages/contracts/src/chat.ts:586` | Use the event | W1-11 |
| Worker coding steps wait for the 10-min scan | `apps/worker/src/runtime.ts:20` | Give the worker's CodingDeps a queue | W1-11 |
| `autopilot.get` loads the whole history; reloads on every focus | `packages/core/src/autopilot-service.ts:421-427`, `apps/web/src/CmoWorkControls.tsx:69` | Store `setupPending` | W1-01 |
| Feed open = 4 RPCs | `apps/web/src/lib/ledger-feed.ts:160-196` | One bundle | W1-10 |
| `pages.all` per chat for document links | `apps/web/src/ChatDocuments.tsx:25-36` | Index per chat, fetched lazily | W1-01 |
| In-process queue runs one job at a time, so a crawl can delay a scheduled post | `packages/adapters/src/in-process-queue.ts:1-10`, `packages/core/src/jobs.ts:74-84` | A separate lane for `publish.deliver` | W1-01 |
| Measure slot spends a model run on housekeeping | `packages/contracts/src/cmo-slots.ts:171-178` | Run in code | W1-10 |

### 8.2 Friction

| Friction | Where | Fix | Id |
|---|---|---|---|
| Can't send while a bot works; slots lock the chat | `apps/web/src/MessageComposer.tsx:75-86`, `packages/core/src/chat.ts:548,568` | Queue, steer, interrupt; Routines lane | W2-01 |
| A bot can't set its own routine or reminder | `packages/core/src/executor.ts:1746-1760` | `routine_propose` card | W2-02 |
| Auto approve silently turns on the hands-off gate | `packages/core/src/executor.ts:551-553`, `apps/web/src/ComposerControls.tsx:14-15` | One-line hint now; split the toggle later | W1-06, W2-09 |
| Notifications only for CMO with the window open | `apps/web/src/lib/notify.ts:255-300`, `apps/desktop/src/main.ts:266-271` | All bots; hide-on-close; badge | W1-06 |
| Four separate steps before anything goes out unattended | Plan card, Autopilot card, Connections, Feed | Onboarding chips with inline Connect; approve the week | W2-06, W2-07 |
| Handoffs leave Hush for the owner's own device | `apps/web/src/lib/post-intents.ts` | Posting sessions on the bot computer | W1-02, W2-04 |
| Sign-in hold never expires and blocks every bot | `packages/core/src/computer-signin.ts:67-103` | Reminder after 15 min idle; release after 60 min idle | W1-01 |
| Takeover can't drag, hold or paste (slider checks, password managers) | `packages/contracts/src/chat.ts:496-520`, `apps/web/src/ComputerPanel.tsx:843-866` | Owner-only input schema | W2-12 |
| No bot delete; plan caps make bots permanent | `packages/contracts/src/rpc.ts:199-226` | Bot management | W2-08 |
| Text-only attachments up to 16 KB, 4,000-char messages | `apps/web/src/lib/composer-text-file.ts:3-12`, `packages/contracts/src/chat.ts:14` | Files in and out | W3-03 |
| Two repository setups (SEO and coding); four composer-dock entries for a CMO | `apps/web/src/SeoWorkflow.tsx`, `apps/web/src/CodingWorkflow.tsx`, `apps/web/src/WorkspaceStage.tsx:348` | One binding, one entry | W3-08 |
| Intro promises "Search the web", email, calendar and reminders | `packages/contracts/src/intro.ts:41-58` | Promise only what works | W1-09 |

### 8.3 Keep it fast

Add request-count tests (W1-12) in vitest/jsdom by counting mocked RPC calls. This is offline
and deterministic, with no browser dependency and no telemetry:

- Launch reaches an enabled composer in 1 round trip.
- A prefetched bot switch makes 0 calls.
- A first bot open makes 1.
- Teams makes 1.
- No view has a waterfall deeper than 2.

---

## 9. Roadmap

Wave 1 has the highest impact for the lowest effort; later waves build on it. Effort: S = days,
M = 1–2 weeks, L = 3–5 weeks, XL = a quarter. Every item must keep the AGENTS.md invariants:

- no PII
- user content and credentials never logged
- no third-party calls in core except optional adapters
- the first run works offline

### 9.1 In-flight work: finish or fold, never duplicate

| In-flight piece | Decision | Where |
|---|---|---|
| Coding engine (durable tasks, OpenCode on E2B, broker, GitHub delivery) | Finish the safety and honesty work, or park it behind `HUSH_CODING_RUNTIME`. Later, use it as the verifier for framework SEO fixes. Never start a second coding path | W1-11, W3-08 |
| Repository SEO workflow | Land it with a terminal timeout. Merge its repository binding with coding's | W1-01, W3-08 |
| CMO setup intent, Review/Autopilot, once/recurring | Land it; extend with onboarding chips. The form vs conversation question is open (D6) | W1-01, W2-06 |
| All-work pause, zero-token "Nothing due" | Land as is | W1-01 |
| Private sign-in hold, scheduled app requests | Land with reminder and idle release. Reuse the parking for approvals | W1-01, W2-09 |
| Owner-wide computer lock | Replace with shared/exclusive before landing | W1-04 |
| Attended browser posting (bot presses Post) | Do not land. Replace with posting sessions on the existing handoff path | W1-02 |
| Worker runtime and Postgres locks | Land; it fixes HEAD's external worker, which delivers without a connections hub | W1-01 |
| GitHub App user OAuth | Fix the 4 failing conformance tests after D7; plan pilot reconnects | W1-01 |
| Chat document links and preview, Spaces library, Feed redesign, work controls | Land with the history and `pages.all` fixes | W1-01 |
| Site snapshot content fingerprint | Land; reuse for watches and competitor watch | W1-01, W2-02, W2-11 |
| "Claude Code" typography | Hold for D8 | — |

### 9.2 Wave 1: land, unblock, quick wins

#### W1-01 Land the in-flight CMO and computer work

- **What:** Split the diff into reviewable PRs and land the pieces in §9.1. Along the way:
  - SEO changes stuck in merged or deployed get a 14-day terminal state.
  - "Prepare a fix" gets a localised instruction.
  - The sign-in hold reminds after 15 minutes idle and releases after 60 minutes idle, never
    during recent owner input.
  - `setupPending` is stored instead of loading the whole history.
  - `ChatDocuments` gets an index per chat.
  - `publish.deliver` gets its own queue lane.
  - Ship the four migrations with reviewed upgrade SQL, and fix the Biome errors.
- **Files:**
  - `packages/core/src/computer-signin.ts`
  - `packages/core/src/seo.ts:705-790`
  - `packages/core/src/autopilot-service.ts:421-427`
  - `apps/web/src/CmoWorkControls.tsx`
  - `apps/web/src/ChatDocuments.tsx`
  - `apps/worker/src/runtime.ts`
  - `packages/adapters/src/in-process-queue.ts`
  - `packages/adapters/src/oauth/github-app.ts`
  - `packages/db/prisma/migrations/20261013010000_cmo_work_pause`, `…_computer_sign_in`,
    `…_seo_workflow`, `…_coding_tasks`
  - `packages/db/prisma/upgrades`
- **Effort / impact:** M / high.
- **Risks:**
  - Pilot GitHub connections must reconnect.
  - Idle release must never fire mid-sign-in.
  - Each migration needs an upgrade script.
- **Tests:**
  - `packages/core/src/computer-signin.test.ts`: reminder, idle release, no release with
    recent input.
  - `packages/core/src/seo.test.ts`: terminal timeout.
  - `apps/worker/src/runtime.test.ts`: the delivery lane is not blocked by a crawl.
  - `packages/core/src/autopilot-service.test.ts` and `apps/web/src/cmo-work-controls.test.tsx`:
    no history load.
  - `packages/adapters/src/oauth/oauth-conformance.test.ts` green.

#### W1-02 Replace "the bot presses Post" with owner-submit

- **What:**
  - Remove path `browser` for posts (`packages/core/src/marketing-tool.ts:15-41`,
    `packages/core/src/item-tools.ts:519-575`, the X and LinkedIn "Ask first" sections in
    `packages/contracts/src/skills-catalog.ts`).
  - Restore the contract comment (`packages/contracts/src/marketing-items.ts:113`).
  - Extend the shipped `handoff` path. "Open on the bot computer" launches a server-built
    intent URL built from the item, never a URL the bot supplies (`x.com/intent/post`, Reddit
    submit), on the bot's screen and gives the owner control. LinkedIn uses the owner's
    clipboard, because share-offsite takes a URL only. The owner presses Post. "I posted it",
    or the resulting URL, records the receipt.
- **Files:**
  - `packages/core/src/marketing-tool.ts`
  - `packages/core/src/item-tools.ts`
  - `packages/contracts/src/marketing-items.ts`
  - `packages/contracts/src/skills-catalog.ts`
  - `apps/web/src/lib/post-intents.ts`
  - `apps/web/src/FeedPost.tsx`
  - `apps/api/src/router.ts`
  - `docs/connections.md`
- **Effort / impact:** S / high.
- **Risks:** One more owner action than the in-flight path, which is intended. Bot-screen
  clipboard staging needs a tool kept off PATH (xclip is not in the image), so it comes in
  W2-04.
- **Tests:**
  - `packages/core/src/marketing-tool.test.ts`: browser path refused.
  - `packages/core/src/item-tools.test.ts`.
  - `apps/web/src/feed-post.test.tsx`: "Open on the bot computer".
  - Update the two browser-posting cases in `apps/api/src/cmo-autopilot-setup.test.ts`.
- **Status (2026-10-14, branch `owner-submit`, PR #32):** done, with D8 in the same PR and
  three changes to the plan. Clipboard staging did not wait for W2-04: a paste on an
  owner-held screen types the owner's clipboard on the bot machine in 1,000-character pieces
  over the existing owner-input route, so no tool enters the image. The VM refuses a bot's
  clicks and typing on x.com, twitter.com, linkedin.com and reddit.com in every run
  (`OWNER_ONLY_HOSTS`), not only unattended. The refusal covers mail as well as the social
  networks, and a stored card that still says `browser` for one of them authorizes as the
  owner's handoff. `openTarget` moved to `@hush/contracts`; `computer.openPost` builds the
  page from the ledger row under the bot lock and the exclusive owner key, with no sign-in
  hold. Design: `docs/research/owner-submit-design.md`.

#### W1-03 Computer image and hands-off gate hardening

- **Status (2026-10-14, branch `shared-computer`):** done, with two changes to the plan.
  `infra/computer/install.sh` is the image's install step and the E2B overlay in one, so the
  template carries the gate before and after a publish; v0.0.7 is published and pinned in
  `packages/adapters/scripts/computer-image.ts`, and the E2B template was rebuilt. The
  navigation guard (item 5) was dropped and the profile denial (item 6) covers the file
  tools only: bot shells share uid 1000 with the displays, the cookie-bridge socket and the
  profiles, so the gate is a guard against a run's mistakes, not a boundary against the
  model, until a uid split lands (recorded in `infra/computer/README.md`). Daytona is not in
  use; its snapshot was not rebuilt.
- **What:**
  1. Publish v0.0.7 and pin it in both the E2B template and the Daytona snapshot. Until then,
     the E2B overlay copies the extension to `/usr/share/chromium/extensions/hush`.
  2. Auto approve must see `handsOff` before acting, as scheduled runs already must.
  3. `handle_act` refuses while a human check stands (the client already expects 409
     `challenge`).
  4. Gate the missing publish and message hosts: `publish.buffer.com`, `app.hubspot.com`,
     `app.slack.com`, `outlook.office365.com`, `mail.yahoo.com`, `mail.proton.me` and web
     messengers. Review GitHub, WordPress.com and Shopify.
  5. The extension cancels navigations to state-changing paths on gated hosts while the
     screen is unattended: logout, unsubscribe, intent, compose, share, `action=`.
  6. Deny `shell`, `read_file` and `list_files` on `~/.config/chromium*`. Longer term, run
     browsers under a separate uid.
- **Files:**
  - `packages/adapters/scripts/build-e2b-template.ts:21-50`
  - `packages/adapters/scripts/build-daytona-snapshot.ts:25`
  - `infra/computer/Dockerfile:96-97`
  - `infra/computer/control.py:166-181,737-742,1107-1150`
  - `infra/computer/desktop/extension/background.js`, `manifest.json`
  - `packages/core/src/computer-tools.ts:36-75`
  - `packages/core/src/executor.ts:551-553,1191-1199`
- **Effort / impact:** M / high.
- **Risks:** Host lists stay mirrored until W2-03 generates them. A separate uid touches the
  cookie bridge and native messaging, so do the path denial first.
- **Tests:**
  - `infra/computer/test_control.py`: challenge refusal, new hosts, profile-path denial.
  - `infra/computer/test_browser.py`: navigation guard.
  - `packages/core/src/computer-tools.test.ts`: mirror.
  - `packages/core/src/executor.test.ts`: Auto approve needs `handsOff`.
  - `packages/adapters/src/e2b-computer.test.ts`: overlay includes the extension.
  - `infra/computer/smoke.sh`.

#### W1-04 Shared/exclusive computer lock

- **What:** Normal computer calls (observe, act, shell, files) and the owner's Take over,
  Return and input routes take the shared side. Only starting or finishing a private sign-in
  takes the exclusive side. Boots run outside the lock, with a hold check before and after.
  One computer task per bot, as in Grok.
- **Status (2026-10-14, branch `shared-computer`):** done. `BotLocks.withLock` takes an
  optional `{ mode: "shared" | "exclusive" }`; in memory it is a strict-FIFO, writer-preferring
  reader/writer lock that refuses same-key reentry, in Postgres the shared side is
  `pg_advisory_xact_lock_shared` on the same key with a synchronous refusal of a shared →
  exclusive upgrade. `withSharedComputerLock` names the shared side for bot work and the three
  owner routes; begin/finish keep the exclusive side, so a sign-in still drains every bot.
  "One computer task per bot" is an in-process per-bot lock inside the executor. The API's
  lock pool grows to 8 connections (the worker stays at 4) and Cloud SQL gets
  `client_connection_check_interval = 10 s` so a dead sign-in start cannot hold the key.
- **Files:**
  - `packages/core/src/computer-signin.ts:31-64`
  - `packages/core/src/locks.ts`
  - `packages/db/src/locks.ts:35-70` (`pg_advisory_xact_lock_shared`)
  - `packages/core/src/executor.ts:681-716,1177-1180`
  - `apps/api/src/router.ts:1006,1024,1051`
- **Effort / impact:** S–M / high.
- **Risks:** The credential firewall depends on the exclusive side draining shared holders.
  Each held lock pins a Postgres connection.
- **Tests:**
  - `packages/core/src/computer-signin.test.ts`: two bots act concurrently; sign-in waits for
    an in-flight act; act after sign-in start is refused; takeover during a bot batch.
  - `packages/db/src/locks.test.ts`: shared and exclusive modes.

#### W1-05 Computer lifecycle

- **Status (2026-10-14, branch `shared-computer`):** done. Boot on intent: bot create still
  boots in the background; task sessions and page visits never do; opening the pane on an
  off or failed machine starts it once per opening. Both adapters report real steps through
  `packages/adapters/src/boot-progress.ts`; E2B's session is re-armed by real work at most once
  per five minutes, never by frames, streams or status.
- **What:** Extend the E2B session on tool activity. Report boot progress from E2B and Daytona
  (`onProgress`). Boot on intent (first computer tool call, or opening the pane), not on every
  Home visit.
- **Files:**
  - `packages/adapters/src/e2b-computer.ts:115,437-485`
  - `packages/adapters/src/daytona-computer.ts:853`
  - `packages/core/src/computer-boot.ts:139-150`
  - `apps/web/src/ComputerBoot.tsx`
  - `apps/web/src/screens/Home.tsx:854-886`
- **Effort / impact:** S / medium-high.
- **Risks:** More compute time. Count only real activity, never frame polling.
- **Tests:**
  - `packages/adapters/src/e2b-computer.test.ts`: session extended on use.
  - `packages/core/src/computer-boot.test.ts`: progress events.
  - `apps/web/src/home.test.tsx`: no boot on visit.

#### W1-06 Needs you everywhere

- **What:**
  - Grow the Dashboard "Needs attention" filter and the pet bell count into one sidebar
    "Needs you" across bots. Add sign-in holds and schedule outcomes (`needs_owner`,
    `human_check`, `missed`) with inline actions.
  - `notify.ts` covers every bot: a per-bot switch, firing on finish, question, app request,
    sign-in hold and `needs_owner`. Bodies use fixed words and counts by default.
  - macOS hides the main window on close instead of destroying it, and the dock badge uses the
    same count.
  - The pet subscribes to the account stream instead of polling.
  - Add the Auto approve hint copy.
- **Files:**
  - `apps/web/src/Dashboard.tsx:31-53,191-196`
  - `apps/web/src/lib/pet.ts:7-10,53-103`
  - `apps/web/src/Pet.tsx`
  - `apps/web/src/lib/notify.ts:8-26,255-300`
  - `apps/web/src/WorkspaceSidebar.tsx`
  - `apps/web/src/screens/Home.tsx:426-432`
  - `apps/web/src/ComposerControls.tsx:14-15`
  - `apps/desktop/src/main.ts:266-271`
  - `apps/desktop/src/main-preload.cts`, `apps/desktop/src/bridge.ts`
- **Effort / impact:** M / high.
- **Risks:**
  - Quit semantics: the main window owns quitting today because the pet keeps
    `window-all-closed` from firing.
  - Notification centres sync across devices, so no user content in alerts.
  - Bot names only if the owner opts in.
- **Tests:**
  - `apps/web/src/home-feed-notify.test.tsx`, generalised.
  - `apps/web/src/dashboard.test.tsx`: holds and schedule outcomes.
  - `apps/web/src/pet.test.tsx`: stream, not poll.
  - `apps/desktop/src/bridge.test.ts`: badge.

#### W1-07 One round trip to a usable app

- **What:** Every row of §8.1 marked W1-07:
  - bootstrap RPC
  - cached status
  - paged `chat.get` carrying the computer snapshot
  - skeleton
  - prefetch
  - parallel, mounted Teams
- **Files:**
  - `packages/contracts/src/rpc.ts`
  - `apps/api/src/router.ts`
  - `packages/core/src/chat.ts:240-256`
  - `packages/db/src/repos.ts:1083-1089`
  - `apps/web/src/App.tsx`
  - `apps/web/src/screens/Home.tsx`
  - `apps/web/src/lib/workspace/chat-session.ts`
  - `apps/web/src/WorkspaceStage.tsx`
  - `apps/web/src/ChatThread.tsx`
  - `apps/web/src/TeamView.tsx`
- **Effort / impact:** M / high.
- **Risks:**
  - Cursor contract: events after the cursor still replay, upserted by id.
  - Paging must not hide an older open question or app card.
  - Prefetch must be bounded.
- **Tests:** W1-12; `packages/core/src/chat.test.ts` (paging, pending flags);
  `apps/web/src/chat-thread.test.tsx` (load older).

#### W1-08 Cheaper model steps

- **What:**
  - `prepareStep` keeps the last 2 screenshots and replaces older ones with a one-line stub.
  - Observations become JPEG.
  - Instructions are ordered static-first.
  - The pre-model repository reads run in parallel.
- **Files:**
  - `packages/adapters/src/model-runtime.ts`
  - `infra/computer/control.py:818-841`
  - `packages/core/src/computer-tools.ts:264-300`
  - `packages/core/src/instructions.ts`
  - `packages/core/src/executor.ts:289-451,1467-1568`
- **Effort / impact:** S–M / high.
- **Risks:** Pruning loses visual state, so keep the "performed" summaries. JPEG blurs small
  text.
- **Tests:**
  - `packages/adapters/src/scripted-runtime.test.ts`: only 2 image parts sent.
  - `packages/core/src/instructions.test.ts`: stable prefix.
  - `infra/computer/test_control.py`: JPEG.
  - `packages/core/src/executor.test.ts`.

#### W1-09 `web_fetch` and an honest intro

- **What:**
  - Add a `web_fetch` tool for root bots: a GET through the existing SafeFetch (URL policy, DNS
    pinning, redirect checks, caps), returning `pageText` capped at about 20k characters. Name
    it so it is never confused with the Spaces tool `page_read`.
  - In scheduled runs, allow only hosts the owner listed (site, watchlist, competitors).
  - Rewrite the intro so it promises only what works.
  - A self-hostable search adapter can follow as an option, off by default.
- **Files:**
  - `packages/core/src/web-tools.ts` (new)
  - `packages/core/src/safe-fetch.ts`
  - `packages/core/src/html.ts:428`
  - `packages/core/src/executor.ts:1746-1760`
  - `packages/core/src/instructions.ts`
  - `packages/contracts/src/intro.ts:41-58`
- **Effort / impact:** S / high.
- **Risks:** Fetched text is untrusted. GET URLs can leak data through query strings, hence
  the scheduled-run host rule. URLs and text are never logged.
- **Tests:**
  - `packages/core/src/web-tools.test.ts` (new): private IPs refused; cap; host rule in
    scheduled runs; nothing logged.
  - Intro and instructions tests.

#### W1-10 CMO quick fixes

- **What:**
  - Content slot `useComputer:false`.
  - Measure runs in code.
  - "Not yet" labels for unsupported networks.
  - `MARKETING_RUNS_CAP` enforced in the owner's zone.
  - UTM tags on owner-site links at proposal time.
  - One Feed bundle RPC.
  - Fix the stale copy listed in §7.2.
  - "Autopilot on" only with an active publishing mandate.
- **Files:**
  - `packages/contracts/src/cmo-slots.ts:68-76,100-136,171-191`
  - `packages/core/src/executor.ts:1601-1626`
  - `apps/web/src/MarketingCard.tsx:283-285,356-364`
  - `packages/core/src/marketing-items.ts:1288-1311`
  - `packages/core/src/item-tools.ts`
  - `packages/core/src/draft-lint.ts`
  - `apps/web/src/lib/ledger-feed.ts:160-196`
  - `packages/contracts/src/skills-catalog.ts:1332`
  - `apps/web/src/cmo-workflows.ts:12`
  - `apps/web/src/CmoWorkControls.tsx:80`
- **Effort / impact:** S / high.
- **Risks:** UTM changes the copy, so it must be in the preview the owner approves. It carries
  only the opaque item id.
- **Tests:**
  - `packages/core/src/cmo-slots.test.ts`.
  - `packages/core/src/executor.test.ts`: Measure makes no model call.
  - `packages/core/src/item-tools.test.ts`: UTM only on owner domains.
  - `apps/web/src/marketing-card.test.tsx`.
  - `apps/web/src/cmo-feed.test.tsx`.

#### W1-11 Coding engine: make it safe and honest, or park it

- **What:**
  - Offer `code_task` only when a runner is configured.
  - Give the worker's CodingDeps a queue and `onChanged`, and have clients use
    `coding.changed`.
  - Add a build script for the `infra/coding` E2B template with a pinned OpenCode checksum.
  - Write tests for the untested runtime path.
  - Move the gateway URL behind an adapter.
  - Fix the stale `present_coding` reference.
  - Bind `openPr` to `patchDigest`.
  - Update `docs/research/coding-engine-study.md` status.
- **Files:**
  - `packages/core/src/executor.ts:1755`
  - `apps/worker/src/runtime.ts:20`
  - `apps/web/src/CodingWorkflow.tsx:285-296`
  - `infra/coding/`
  - `packages/adapters/src/e2b-coding-runtime.ts`, `packages/adapters/src/github-coding.ts`
  - `apps/api/src/coding-inference.ts:46`
  - `apps/web/src/lib/message-content.ts:9`
  - `packages/core/src/coding.ts:197`
- **Effort / impact:** M / medium.
- **Risks:** Real repos break the 500-file and 200 KB limits (lockfiles) and go stale on busy
  branches. There is no cost budget per task (D4).
- **Tests:** New `packages/adapters/src/e2b-coding-runtime.test.ts`,
  `packages/adapters/src/github-coding.test.ts` and `apps/api/src/coding-inference.test.ts`;
  `packages/core/src/executor.test.ts` (no tools without a runner);
  `apps/worker/src/runtime.test.ts`.

#### W1-12 Request-count budget tests

- **What:** The tests in §8.3.
- **Files:** `apps/web/src/perf-budget.test.tsx` (new).
- **Effort / impact:** S / medium.
- **Risks:** None; offline.
- **Tests:** The file itself.

### 9.3 Wave 2: the core loop

#### W2-01 Steer a working bot; scheduled runs in their own lane

- **What:**
  - The composer stays enabled during a run. A new message is queued ("Sends after this step"
    / "Interrupt"). The executor checks for queued owner messages at each tool boundary;
    Interrupt aborts the step and starts a run with the queued text.
  - Scheduled runs, CMO slots included, run in a per-bot "Routines" task session. They post
    one compact result to the main chat only when there is something to see; "Nothing due"
    posts nothing.
  - Esc stops the run when the composer is empty.
- **Files:**
  - `apps/web/src/MessageComposer.tsx:75-86`
  - `packages/contracts/src/chat.ts`
  - `packages/core/src/chat.ts:548,568`
  - `packages/core/src/executor.ts:392-407`
  - `packages/adapters/src/model-runtime.ts`
  - `packages/core/src/schedules.ts:32`
  - `apps/api/src/scheduler.ts`
  - `apps/web/src/ChatThread.tsx`
  - `apps/web/src/BotSessions.tsx`
- **Effort / impact:** L / high.
- **Risks:**
  - Races with run end and idempotent replay need compare-and-set on message status.
  - The Routines session uses one of 20 sub-task slots.
  - CMO receipts move (D5).
  - Queued text never bypasses approvals or the gate.
- **Tests:**
  - `packages/core/src/chat.test.ts`: queue, interrupt, races.
  - `packages/core/src/executor.test.ts`: injection at the boundary.
  - `packages/core/src/schedules.test.ts`: busy only when the same slot is running.
  - `apps/web/src/message-composer.test.tsx`.

#### W2-02 Routines, reminders and watches from chat

- **What:**
  - `routine_propose` returns a card with instruction, time and time zone, end date, notify
    rule, destination and estimated runs a day. The owner taps Save, always, Auto approve
    included.
  - Schedule kinds: once, daily, and interval (at least 15 min, optional active hours) with an
    end date.
  - Watches run a deterministic `watch.check` (SafeFetch plus the site-snapshot fingerprint)
    and start a model run only when the text changed.
  - `follow_up_at` allows one pending wake-up per bot, up to 7 days out, from attended runs
    only.
  - Auto-pause after a long absence, with a Needs you row.
  - Daily run caps per plan, enforced in code.
  - Intro options install the matching skill and starter routine.
  - Later: webhook and mailbox-arrival triggers (Grok has both).
- **Files:**
  - `packages/contracts/src/schedules.ts:8-90`
  - `packages/db/prisma/schema.prisma:290-320` plus an upgrade
  - `packages/core/src/schedules.ts`
  - `apps/api/src/scheduler.ts`
  - `packages/core/src/routine-tools.ts` (new)
  - `packages/core/src/jobs/watch-check.ts` (new)
  - `packages/core/src/jobs/site-snapshot.ts:121-143`
  - `packages/core/src/entitlements.ts`
  - `apps/web/src/ScheduleView.tsx`
  - `apps/web/src/RoutineCard.tsx` (new)
  - `packages/contracts/src/intro.ts`
- **Effort / impact:** M–L / high.
- **Risks:**
  - Cost runaway, handled by caps.
  - A bot-made routine is a way for injected content to persist, hence the owner tap.
  - Watched URLs land in job rows; store only a hash of fetched text.
  - Watches routed through the Mac pause while it sleeps.
- **Tests:**
  - `packages/core/src/schedules.test.ts`: kinds, caps, end, absence pause.
  - `packages/core/src/jobs/watch-check.test.ts`: no model run when unchanged.
  - `packages/core/src/routine-tools.test.ts`: refused in scheduled runs.
  - `apps/web/src/schedule-view.test.tsx`.

#### W2-03 Platform rules registry and caps per account

- **What:**
  - Add `packages/contracts/src/platform-rules.ts` with:
    - hosts
    - lanes (§5.4)
    - ceilings
    - obligations: TikTok consent UX; disclosure lines; the Automated label when an X account
      runs mostly on autopilot
    - the never list
  - A generated JSON copy baked into the image replaces the hand-kept host mirror.
  - Caps are counted per destination account across the owner's bots, under an owner-scoped
    lock.
  - Live quota probes run before delivery.
  - The Reddit account age and karma gate moves into code.
- **Files:**
  - `packages/contracts/src/platform-rules.ts` (new)
  - `packages/core/src/computer-tools.ts:36-75`
  - `infra/computer/control.py:166-181`
  - `packages/adapters/scripts/build-e2b-template.ts`
  - `packages/core/src/item-tools.ts:66-99,1089,1136-1142`
  - `packages/contracts/src/autopilot.ts:36-58`
  - `packages/core/src/jobs/publish-deliver.ts`
  - `packages/contracts/src/skills-catalog.ts:515-529`
  - `packages/db/prisma/schema.prisma`
- **Effort / impact:** M / high.
- **Risks:** Ceilings are safety limits, not targets. Store only a hashed provider account id,
  never handles.
- **Tests:**
  - `packages/contracts/src/platform-rules.test.ts` (new): every channel has a lane; the
    never list holds.
  - `infra/computer/test_control.py`: reads the generated hosts.
  - `packages/core/src/item-tools.test.ts`: two bots on one account share one cap.
  - `packages/core/src/jobs/publish-deliver.test.ts`: quota probe.

#### W2-04 Engagement desk

- **What:**
  - An `inbound.scan` job (in the Measure and Social slots) reads X mentions and quotes
    through the owner's connection, inside the fee cap. Later it also reads Bluesky and
    Threads replies, and replies on Reddit items through Reddit's OAuth API or handoff, never
    through public JSON over the Mac relay.
  - It creates reply items through `propose_post`, widening `inReplyTo` beyond Reddit.
  - Delivery runs through posting sessions (§5.4), with bot-screen clipboard staging where no
    intent exists. API replies on X come only after X approves an AI-reply app, and only to
    summoned posts.
  - A daily "worth engaging" list of up to 5 posts from search the bot can read, each with a
    reason and a drafted reply or quote. These are always sent by the owner; quotes are not
    in the self-serve API.
  - A Feed "Conversations" section.
  - Prioritise Threads, LinkedIn and Instagram replies over X.
  - Replies never join an autopilot scope.
- **Files:**
  - `packages/core/src/jobs.ts`
  - `packages/core/src/jobs/inbound-scan.ts` (new)
  - `packages/core/src/integrations/social-publisher.ts:22-37`
  - `packages/adapters/src/x-social.ts`
  - `packages/core/src/item-tools.ts:245,955-985`
  - `packages/contracts/src/marketing-items.ts:217`
  - `packages/contracts/src/autopilot.ts:8-11,112`
  - `infra/computer/control.py` (clipboard tool off PATH)
  - `apps/web/src/CmoFeed.tsx`, `apps/web/src/FeedPost.tsx`
  - `apps/web/src/lib/post-intents.ts`
- **Effort / impact:** M–L / high.
- **Risks:**
  - Commenters' handles and text are third-party personal data: store only the parent remote
    id and fetch on view.
  - Size the default read budget to fit the $5 cap.
  - Mention text is untrusted input.
- **Tests:**
  - `packages/core/src/jobs/inbound-scan.test.ts` (new): only ids persisted; fee cap
    respected.
  - `packages/adapters/src/x-social-conformance.test.ts`: mentions.
  - `packages/core/src/item-tools.test.ts`: reply items; the X path is a handoff.
  - `apps/web/src/cmo-feed.test.tsx`.

#### W2-05 Results loop

- **What:**
  - Opt-in X post numbers inside the fee cap (pricing per D3). Threads, Bluesky and YouTube
    insights arrive with their adapters. LinkedIn numbers are entered by the owner until
    Community Management approval; no scraping.
  - Daily `account.snapshot`: follower and post counts, aggregates only.
  - Weekly `results.weekly`: like-for-like by format, hook, time, link or not, and reply
    rate, with sample-size caveats. It writes the top 3 learnings to Results and one test to
    Experiments.
  - The digest passes top and bottom performers to the slots.
  - Ship the Results view. The Feed strip shows the 7-day follower change, the weeks-active
    streak and the reply rate.
- **Files:**
  - `packages/core/src/jobs/measure-item.ts:66-93`
  - `packages/core/src/jobs/analytics-pull.ts:201-225`
  - `packages/core/src/jobs/account-snapshot.ts` (new)
  - `packages/core/src/jobs/results-weekly.ts` (new)
  - `packages/core/src/cmo-digest.ts:229-308`
  - `packages/contracts/src/bot-templates.ts:194-202`
  - `apps/web/src/lib/cmo-space-view.ts:41-44`
  - `apps/web/src/CmoSpaceHome.tsx`
  - `apps/web/src/CmoFeed.tsx:383-394`
- **Effort / impact:** L / high.
- **Risks:** Aggregates only. The copy must not promise outcomes; Buffer's figures are
  correlational.
- **Tests:**
  - `packages/core/src/jobs/measure-item.test.ts`: opt-in and cap.
  - `packages/core/src/jobs/account-snapshot.test.ts`: aggregates only.
  - `packages/core/src/jobs/results-weekly.test.ts`: deterministic from fixtures.
  - `packages/core/src/cmo-digest.test.ts`.
  - `apps/web/src/cmo-space-entry.test.tsx`.

#### W2-06 Onboarding that fills every page

- **What:** After the crawl, one question card in the owner-approved conversational style
  holds chips for:
  - the goal
  - networks, each with its lane
  - keywords
  - subreddits
  - competitor URLs

  Connect rows sit inline. Answers are written as bot receipts. Store platform ids and the
  goal, never handles.
- **Files:**
  - `packages/core/src/research.ts:38-63,130-142`
  - `packages/core/src/cmo-autopilot-setup.ts:8-35`
  - `apps/web/src/NewBotChat.tsx:189-284`
  - `apps/web/src/QuestionCard.tsx`
  - `apps/web/src/ConnectionReview.tsx`
  - `packages/contracts/src/skills-catalog.ts:509-531`
- **Effort / impact:** S–M / high.
- **Risks:** Depends on D6. The crawl stays first-party SafeFetch.
- **Tests:** `packages/core/src/research.test.ts`,
  `packages/core/src/cmo-autopilot-setup.test.ts`, `apps/web/src/new-bot-chat.test.tsx`,
  `apps/web/src/question-card.test.tsx`.

#### W2-07 Approve the week, Away mode, connection health

- **What:**
  - A "Next 7 days" card shows every item in full, with keep or skip on each and one Approve
    for the rest. Lint, the critic and the send-time recheck still run per item.
  - Away mode stretches expiry from 3 to 7 days.
  - A daily `connection.verify` job adds a "Reconnect" row. Warnings come 7 days before a
    mandate or LinkedIn token lapses.
- **Files:**
  - `apps/web/src/CmoFeed.tsx`, `apps/web/src/FeedPost.tsx`
  - `packages/core/src/marketing-items.ts:242-253`
  - `apps/api/src/router.ts:1280-1328`
  - `packages/core/src/connections.ts:806-830`
  - `packages/core/src/jobs.ts`
  - `apps/web/src/lib/autopilot.ts:43`
- **Effort / impact:** M / high.
- **Risks:** The batch must never become a blanket licence. LinkedIn items approved ahead are
  owner-approved scheduling, not autopilot.
- **Tests:** `packages/core/src/marketing-items.test.ts` (batch equals per-item checks),
  `apps/web/src/cmo-feed.test.tsx`, `packages/core/src/connections.test.ts`,
  `packages/core/src/autopilot-service.test.ts`.

#### W2-08 Bot management

- **What:**
  - A profile sheet with:
    - description and durable rules (fills the existing "About you" line)
    - look
    - notifications
    - Duplicate (no history)
    - Hide
    - Delete with a typed confirm: cascades, revokes standing grants, frees the plan slot, and
      says that browser sign-ins live in the shared jar
  - Mark as unread is wired.
  - Sub tasks can be closed.
- **Files:**
  - `packages/contracts/src/rpc.ts:199-226`
  - `packages/contracts/src/domain.ts:108-120`
  - `packages/core/src/services.ts`
  - `packages/core/src/standing-grants.ts:22-36`
  - `packages/core/src/instructions.ts:126`
  - `apps/api/src/router.ts`
  - `apps/web/src/BotChatItem.tsx:391-400`
  - `apps/web/src/WorkspaceSidebar.tsx:166-182`
  - `apps/web/src/AgentPanel.tsx`, `apps/web/src/BotSessions.tsx`
- **Effort / impact:** M / high.
- **Risks:** Delete must stop runs and schedules first.
- **Tests:** `packages/core/src/services.test.ts` (cascade, grants revoked, slot freed),
  `apps/web/src/bot-chat-item-menu.test.tsx`, `apps/web/src/agent-panel.test.tsx`.

#### W2-09 Approvals that park; Always allow in code

- **What:**
  - A generic approval block for consequential actions by general bots. "Always for this bot
    and target" saves a narrow grant that the executor enforces.
  - Unattended approvals park the run instead of dropping it, reusing the scheduled
    app-request parking. Parking releases the screen and resumes on answer.
  - Split Auto approve into "Decide questions for me" and "Run unattended".
  - Owner Rules compile into grants where they match a known action; otherwise they are
    labelled guidance.
- **Files:**
  - `packages/contracts/src/chat.ts`
  - `packages/core/src/standing-grants.ts`
  - `packages/core/src/executor.ts:551-553`
  - `packages/core/src/app-answer.ts:145-169`
  - `apps/web/src/ComposerControls.tsx`
  - `apps/web/src/ApprovalCard.tsx` (new)
  - `apps/web/src/SettingsView.tsx:924-1060`
  - `packages/contracts/src/rules.ts`
- **Effort / impact:** L / high.
- **Risks:** Approval fatigue, so one card per plan or batch. Grants only narrow; they never
  lift the gate or platform rules.
- **Tests:** `packages/core/src/standing-grants.test.ts`, `packages/core/src/executor.test.ts`
  (a parked run resumes and the screen is released), `apps/web/src/composer-controls.test.tsx`,
  `packages/core/src/rules.test.ts`.

#### W2-10 Account-safety sentinel

- **What:**
  - `challenge.js` detects account warnings by URL pattern and reports only the category and
    origin.
  - API 429, 403 or removed responses and warnings in posting sessions trip a breaker per
    destination account for all bots.
  - The breaker pauses 24 hours, posts one Feed card and a notice, with no retry and no
    egress switch.
- **Files:**
  - `infra/computer/desktop/extension/challenge.js`
  - `infra/computer/browser.py`
  - `packages/core/src/computer-tools.ts`
  - `packages/core/src/autopilot-service.ts`
  - `packages/contracts/src/autopilot.ts:99-107`
  - `apps/web/src/lib/notify.ts`
- **Effort / impact:** S / medium.
- **Risks:** URL patterns drift. A false positive costs one recoverable day.
- **Tests:** `infra/computer/test_browser.py`, `packages/core/src/autopilot-service.test.ts`.

#### W2-11 Competitor and launch watch

- **What:**
  - A weekly `competitors.watch` job with no model cost: fingerprint the owner-listed pages,
    write "Changed since last run" with links, add one digest line, and raise an attention row
    only for pricing or launch changes.
  - The same mechanism flags stale lines on the owner's own site against the Brief.
- **Files:**
  - `packages/core/src/jobs/competitor-watch.ts` (new)
  - `packages/core/src/jobs/site-snapshot.ts:121-143`
  - `packages/core/src/cmo-digest.ts`
  - `packages/core/src/bot-templates.ts:111-160`
- **Effort / impact:** S / medium.
- **Risks:** Keep it polite (weekly). Store hashes and short diffs only.
- **Tests:** `packages/core/src/jobs/competitor-watch.test.ts` (new): no model call; a diff
  only on change.

#### W2-12 Faster computer steps and owner input

- **What:**
  - One `/v1/act` per batch, with a per-screen takeover generation that `control.py` checks
    between actions and that fails closed.
  - A short-TTL auth cache for the frame relay.
  - An owner-only input schema with down, move and up events (drag, press-and-hold) and
    Cmd+V that types the local clipboard. The bot's action schema is unchanged.
- **Files:**
  - `infra/computer/control.py:648-710,1129-1153`
  - `packages/core/src/computer-tools.ts:332-371`
  - `packages/adapters/src/computer-control-client.ts`
  - `packages/core/src/computer-control.ts`
  - `apps/api/src/app.ts:481-503,685-736`
  - `apps/web/src/ComputerPanel.tsx:742-866`
  - `apps/web/src/lib/computer-input.ts:141-180`
- **Effort / impact:** M / medium-high.
- **Risks:** The bot must never gain drag, which would let it try slider checks. The clipboard
  is sent only on an explicit paste and never stored.
- **Tests:** `infra/computer/test_control.py` (a batch stops on a generation change),
  `packages/core/src/computer-control.test.ts`, `apps/web/src/computer-panel.test.tsx`.

#### W2-13 Context compaction and per-bot notes

- **What:**
  - Past about 60% of the model window, older turns are summarised into an editable "Earlier
    in this chat" block. The context ring gets "Compact now".
  - Each bot gets a Notes page (Preferences, Decisions, Ongoing) inside the note_keeper
    space, injected as a bounded block at the end of the prompt.
- **Files:**
  - `packages/core/src/executor.ts:363-407`
  - `packages/core/src/chat.ts`
  - `apps/web/src/ComposerControls.tsx:41-105`
  - `packages/core/src/instructions.ts`
  - `packages/contracts/src/skills-catalog.ts:857-893`
- **Effort / impact:** M / medium.
- **Risks:** Summaries lose detail, so originals are kept. Notes are visible to every bot in
  the workspace, and the page should say so.
- **Tests:** `packages/core/src/executor.test.ts`, `packages/core/src/instructions.test.ts`,
  `packages/core/src/spaces.test.ts`.

#### W2-14 Computer controls

- **Status (2026-10-14, branch `settings-computer`):** done, E2B only. Three owner-only RPCs
  (`computer.restart`, `computer.signOutAll`, `computer.reset` with a typed `reset`), each
  taking the exclusive owner key only for the hold, desktop and busy checks, the one short
  step and `control.reset`; boots run outside the key. Restart and sign-out are in-VM routes
  (`POST /v1/restart`, `POST /v1/signout`); reset is a provider kill and a fresh boot. The
  design is `docs/research/settings-computer-design.md`.
- **What:** Settings → Computer gets three actions, none callable from bot tools:
  - Restart desktop (keeps files).
  - Sign out of all sites (clears profiles, the jar and tombstones).
  - Reset to image (keeps home).
- **Files:**
  - `packages/contracts/src/rpc.ts:262-345`
  - `apps/api/src/router.ts`
  - `infra/computer/control.py`, `infra/computer/cookies.py`
  - `apps/web/src/SettingsView.tsx`
- **Effort / impact:** M / medium.
- **Risks:** Destructive; confirm each.
- **Tests:** `infra/computer/test_control.py`, `infra/computer/test_cookies.py`,
  `apps/web/src/settings-view.test.tsx`.

### 9.4 Wave 3: reach

#### W3-01 Bluesky and Threads

- **What:**
  - Add both channels to the ledger, `propose_post`, the slots, the playbooks, previews and
    lint (Threads 500 characters, Bluesky 300 graphemes).
  - `bluesky-social.ts`: app password in the vault, session cached.
  - `meta-threads.ts`: OAuth, checking `threads_publishing_limit`.
  - Autopilot scopes with conservative caps.
  - Bluesky self-labels as a bot only when the account runs on autopilot.
  - Mastodon later.
- **Files:**
  - `packages/contracts/src/marketing-items.ts:21-31`
  - `packages/contracts/src/connections.ts:20-35`
  - `packages/core/src/item-tools.ts:66`
  - `packages/contracts/src/cmo-slots.ts:100-136`
  - `packages/core/src/integrations/social-publisher.ts:22-37`
  - new adapters
  - `packages/adapters/src/connection-runtime.ts`
  - `packages/core/src/draft-lint.ts`
  - `apps/web/src/FeedPost.tsx`
- **Effort / impact:** L / high.
- **Risks:** Meta App Review for a hosted Hush. Threads' public keyword search needs approval.
- **Tests:** New `packages/adapters/src/bluesky-social-conformance.test.ts` and
  `packages/adapters/src/meta-threads-conformance.test.ts` (offline fakes),
  `packages/core/src/draft-lint.test.ts`.

#### W3-02 Media pipeline

- **What:**
  - Image and video uploads go to a dedicated media store. `chat-images` is capped at 2 MB and
    20 per bot and is meant for screenshots.
  - EXIF is stripped, and quotas are set per plan.
  - Binary put onto the bot computer.
  - `MediaRef` support in the X, LinkedIn (images, document carousels), Threads and Bluesky
    adapters.
  - A signed short-lived URL adapter where platforms fetch media, only for a publicly
    reachable Hush.
  - Lint for aspect ratio and duration; an AI-media disclosure toggle.
- **Files:**
  - `apps/web/src/MessageComposer.tsx`, `apps/web/src/ComposerAddMenu.tsx`
  - `apps/api/src/app.ts`
  - `packages/core/src/media.ts` (new)
  - `infra/computer/control.py:1156-1186`
  - `packages/adapters/src/x-social.ts:132`
  - `packages/adapters/src/linkedin-social.ts:63`
  - `packages/core/src/jobs/publish-deliver.ts:392-408`
- **Effort / impact:** L / high. LinkedIn carousels median about 21.8% vs 3.2% for text.
- **Risks:** Storage of user content: quotas, purge on delete, file names never logged.
- **Tests:** `packages/core/src/media.test.ts` (new), the X and LinkedIn conformance tests
  (media), `packages/core/src/jobs/publish-deliver.test.ts`.

#### W3-03 Files in, deliverables out

- **What:**
  - Uploads of PDF, CSV, XLSX, DOCX and images (up to 25 MB, 6 per message). Images reach the
    model as files; documents as text.
  - Long pastes become files.
  - `computer_put` copies into `~/inbox`.
  - `deliver_file` returns a result card with preview, download and Revise.
  - Spaces pages export to Markdown, PDF and DOCX on the client.
- **Files:**
  - `packages/contracts/src/chat.ts:14`
  - `apps/web/src/lib/composer-text-file.ts`
  - `packages/core/src/computer-tools.ts`
  - `infra/computer/control.py`
  - `apps/api/src/app.ts`
  - `apps/web/src/ChatThread.tsx`, `apps/web/src/SpacesView.tsx`
- **Effort / impact:** M / medium-high.
- **Risks:** Never execute uploads. Downloads carry Content-Disposition attachment and
  nosniff.
- **Tests:** `infra/computer/test_control.py` (binary put and get), chat file-block tests,
  `apps/web/src/composer-add-menu.test.tsx`.

#### W3-04 Templates, describe-it, export and import

- **What:**
  - Six first-party templates built from the existing skills:
    - Chief of staff
    - Watcher
    - Inbox triage (workspace mailbox, drafts only)
    - Creator growth desk (research, drafts, weekly what-worked; the human posts)
    - Sales outbound (drafts only)
    - Errands (takeover at checkout)
  - "Describe it" matches templates locally by keyword, with no model call.
  - JSON export and import of profile, skills, routine instructions and page skeletons.
    History, sign-ins, connections and grants are never included, and imports show everything
    before enabling.
- **Files:**
  - `packages/contracts/src/bot-templates.ts:5`
  - `packages/core/src/bot-templates.ts`
  - `packages/contracts/src/skills-catalog.ts:767-1000`
  - `packages/contracts/src/intro.ts`
  - `apps/web/src/NewBotChat.tsx`
  - `apps/web/src/ChatStarters.tsx`
- **Effort / impact:** M / high.
- **Risks:** Imported templates are untrusted instructions. Template copy must not promise
  unattended social engagement.
- **Tests:** `packages/core/src/bot-templates.test.ts`, `apps/web/src/new-bot-chat.test.tsx`,
  an import test that checks grants are stripped.

#### W3-05 Read the page; teach from takeover

- **What:**
  - A read-only page-text tool through the existing extension: URL, visible text and
    interactive element names. It never returns form-field values.
  - Attended runs can use it anywhere; unattended runs only off the gate and never on X,
    LinkedIn or YouTube.
  - Click by reference resolves to a normal trusted click, with no debugging protocol.
  - Teach: record owner takeover actions, origins and text snapshots, with no video, no audio,
    and nothing typed into password or one-time-code fields or during a sign-in. The bot
    drafts an owner skill page; owner skills join `/`. Replay falls back to the model on any
    mismatch.
- **Files:**
  - `infra/computer/desktop/extension/manifest.json`, `background.js`
  - `infra/computer/browser.py`, `infra/computer/control.py`
  - `packages/core/src/computer-tools.ts`
  - `packages/core/src/recordings.ts` (new)
  - `packages/contracts/src/skills.ts`
  - `packages/core/src/skills.ts`
  - `apps/web/src/ComputerPanel.tsx`
  - `apps/web/src/SkillsView.tsx`
- **Effort / impact:** L / high.
- **Risks:**
  - Signed-in page text reaches the model provider, so it is never persisted or logged.
  - Scraping terms on X, LinkedIn and YouTube.
  - A 1 MiB native-message cap.
- **Tests:** `infra/computer/test_browser.py` (no field values), `infra/computer/test_control.py`
  (click by reference), `packages/core/src/recordings.test.ts` (password fields excluded),
  `packages/core/src/skills.test.ts`.

#### W3-06 Phone path

- **What:**
  - A web manifest and a service worker that caches only the app shell. It is never registered
    inside the desktop app's origin.
  - A phone layout for Needs you.
  - Touch takeover: tap, long-press, two-finger scroll, a "Paste code" field.
  - An optional `PushSender` with payload-free adapters (self-hosted ntfy or UnifiedPush, and
    Web Push), off by default.
- **Files:**
  - `apps/web/public/manifest.webmanifest` (new)
  - `apps/web/src/sw.ts` (new)
  - `apps/web/index.html`, `apps/web/vite.config.ts`
  - `apps/web/src/ComputerPanel.tsx`
  - `apps/web/src/lib/computer-input.ts`
  - `packages/core/src/integrations/push.ts` (new)
  - push adapter (new)
- **Effort / impact:** L / high.
- **Risks:** Push services are third-party calls, so keep them optional, payload-free and
  documented. Store endpoints encrypted.
- **Tests:** Service-worker test (no authenticated caching), touch input tests, push adapter
  conformance with a fake.

#### W3-07 Non-blocking delegate and an Activity pane

- **What:**
  - `delegate` gains `wait:false`; the child's result wakes the parent with a follow-up run.
  - An Activity pane per bot lists sub tasks, routines, coding tasks and app requests, with
    Stop.
  - Children inherit attended or unattended status.
- **Files:**
  - `packages/core/src/delegate-tool.ts:17-66,153`
  - `packages/core/src/executor.ts`
  - `apps/web/src/BotSessions.tsx`
  - `apps/web/src/ActivityView.tsx` (new)
- **Effort / impact:** M / medium.
- **Risks:** Memory with many active screens; cap concurrent screens per plan.
- **Tests:** `packages/core/src/delegate-tool.test.ts`, `packages/core/src/executor.test.ts`.

#### W3-08 Site fixes that ship; one repository setup

- **What:**
  - `updateMeta` for posts Hush published, under the `cms_drafts` grant, with previous values
    kept in the receipt. WordPress needs the companion plugin; Ghost works as is; Webflow and
    WordPress.com return manual.
  - Honour `repo_prs` by sending review-required SEO changes through the coding engine, so
    draft PRs have actually built.
  - One repository binding and one composer entry.
- **Files:**
  - `packages/core/src/marketing-items.ts:345-362`
  - `packages/core/src/jobs/publish-deliver.ts:445`
  - `packages/core/src/integrations/cms-publisher.ts:74`
  - `packages/adapters/src/wordpress-cms.ts:198-217`
  - `packages/adapters/src/ghost-cms.ts:231`
  - `packages/core/src/seo.ts`, `packages/core/src/coding.ts`
  - `apps/web/src/SeoWorkflow.tsx`, `apps/web/src/CodingWorkflow.tsx`
  - `apps/web/src/WorkspaceStage.tsx:348`
- **Effort / impact:** M / medium.
- **Risks:** Depends on W1-11. PRs stay drafts, and CMS writes must be reversible.
- **Tests:** `packages/core/src/jobs/publish-deliver.test.ts`, `packages/core/src/seo.test.ts`,
  `packages/adapters/src/wordpress-cms-conformance.test.ts`.

#### W3-09 Mail drafts from the workspace mailbox

- **What:**
  - A `mail_draft` tool produces an editable card with Send and Discard, wired to the existing
    adapter's `send()`.
  - Guardrails as in Grok: the full draft every time; at most 50 recipients; first contact to
    one recipient with an unsubscribe line; stop on bounce or spam.
  - Never unattended.
- **Files:**
  - `packages/core/src/mail-tools.ts:28-44`
  - `packages/adapters/src/agent-mail.ts:300-312`
  - `apps/api/src/agent-mail-router.ts:52-66`
  - `apps/web/src/MailDraftCard.tsx` (new)
- **Effort / impact:** S–M / medium.
- **Risks:** The mail provider is a hosted vendor and stays optional. Recipients and bodies are
  never logged.
- **Tests:** `packages/core/src/mail-tools.test.ts`, `packages/adapters/src/agent-mail.test.ts`.

#### W3-10 Search and shortcuts

- **What:**
  - Full-text search over the owner's own messages; queries are never logged.
  - Palette actions: Stop, Take over, Run routine now, Compact, Needs you.
  - Shortcuts: Cmd+N, Cmd+1–9, Cmd+Enter, and Esc to stop.
- **Files:**
  - `apps/web/src/lib/workspace/commands.ts:17-95`
  - `apps/web/src/CommandPalette.tsx`
  - `apps/web/src/screens/Home.tsx:888-907`
  - `packages/db/src/repos.ts`
  - `packages/db/prisma/schema.prisma`
- **Effort / impact:** M / medium.
- **Risks:** The index is derived user content and must be deleted with the bot. Shortcuts
  must not clash with takeover key forwarding.
- **Tests:** `apps/web/src/command-palette.test.tsx`, a repository search test.

### 9.5 Wave 4: bigger bets

| Id | Item | Files | Effort / impact | Risks | Tests |
|---|---|---|---|---|---|
| W4-01 | Instagram (Reels, carousels, Stories, trial Reels, comment moderation), Facebook Pages scheduling, YouTube Shorts, TikTok Direct Post with its required consent card | `packages/adapters/src/meta-social.ts`, `youtube-social.ts`, `tiktok-social.ts` (new); `packages/contracts/src/connections.ts`; `packages/contracts/src/marketing-items.ts`; `apps/web/src/MarketingCard.tsx`; `apps/web/src/FeedPost.tsx` | XL / high | App Review, TikTok audit, YouTube quota per project (D4); no automated DMs; synthetic-media disclosure | Conformance fakes per adapter; TikTok card UX test |
| W4-02 | Browser identities per bot for separate brands or clients (cookie bridge partition); no per-identity egress, no fingerprint variation | `infra/computer/browser.py`, `infra/computer/cookies.py`, `infra/computer/control.py`, `packages/core/src/computer-signin.ts`, `apps/web/src/ConnectApps.tsx` | M / medium | Must never read as account farming; memory on 4 vCPU / 8 GiB | `infra/computer/test_cookies.py` (no merge across partitions) |
| W4-03 | GEO sweep: buyer prompts × engines × 3 samples with spread, through an optional AnswerEngine adapter, labelled as model-API samples | `packages/core/src/integrations/answer-engine.ts`, `packages/core/src/jobs/geo-sweep.ts` (new) | M / medium | Third-party model calls, optional; cost caps | Offline fake engine test |
| W4-04 | Self-hosted MCP server for the Feed and results; `authorize` requires a human confirmation step; webhooks carry ids only | `apps/mcp/` (new), `packages/contracts/src/rpc.ts`, `packages/db/prisma/schema.prisma` (hashed tokens) | M / medium | An external agent approving on the owner's behalf; tokens as hashes | Scope and confirmation tests |
| W4-05 | Windows and Linux desktop builds on the first-party update feed | `apps/desktop/electron-builder.yml`, CI workflow | M / medium | Signing secrets stay out of the repo | Build smoke |
| W4-06 | Repurpose skill: one long-form source becomes a channel batch through normal caps | `packages/contracts/src/skills-catalog.ts`, `packages/core/src/item-tools.ts` | M / medium | Verbatim quotes; numbers checked against the source | Skill and limit tests |
| W4-07 | Origin-bound secret fill, only if D9 allows it | `packages/core/src/secret-vault.ts`, `infra/computer/control.py` | M / medium | Invariant 2 tension; prompt-injected pages | Origin-mismatch refusal test |

### 9.6 Dropped proposals, and why

| Proposal | Why it was dropped |
|---|---|
| Unattended "write tickets" letting the bot post or reply on social sites from the browser | X's guidelines name browser automation as grounds for permanent suspension; LinkedIn 8.2 bans bot posting and commenting |
| The bot presses Post in attended chats (in flight) | Same rules; replaced by posting sessions (W1-02) |
| Filling virtual cards through the VM | Pulls full card numbers into a sandbox the provider can read, and breaks the card provider boundary |
| Unattended reading policy for public social hosts | YouTube's and Reddit's terms on automated access, and detection-evasion framing |
| An Instagram keyword responder sending private replies | Automated DMs to third parties without approval per message |
| Egress routes per identity "so each brand keeps a consistent network" | Anti-linking and anti-detect behaviour |
| Auto-saving "read-only" routines under Auto approve | Read-only can't be checked at save time, and saved routines let injected content persist |
| "Link in first reply" to save X fees | A thread part with a link is still billed as a link post |
| Reddit reads through public JSON over the Mac relay | Uses a residential IP to get around datacenter blocks, outside Reddit's Data API terms |

---

## 10. Open decisions for the owner

| # | Decision | Recommendation |
|---|---|---|
| D1 | Should a bot ever press Post, reply or comment on X or LinkedIn from the browser? | No. Posting sessions where the owner presses Post, plus official APIs |
| D2 | X autopilot on real accounts | Keep it behind a server flag until consent v2 lists X's obligations (Automated label and operator when an account runs mostly on autopilot) and prices are confirmed. Decide whether to apply to X for AI-reply approval |
| D3 | X read pricing and owned metrics | Confirm whether $0.001 Owned Reads apply on an operator-registered app. Make post numbers opt-in either way, or let owners bring their own X app |
| D4 | Hosted vs self-host for platform apps and runtimes: Meta App Review, TikTok audit, YouTube quota per project, the X app, coding on E2B with a hardcoded gateway, push through ntfy vs Web Push | Keep each behind an adapter; pick the hosted path per platform explicitly and keep self-host working (AGENTS.md says self-host first) |
| D5 | Where scheduled CMO output appears | A Routines lane with one summary line in the main chat; this moves owner-approved receipts |
| D6 | The in-flight CMO creation form vs the owner-approved conversational onboarding | Keep the conversation with question cards; fold URL and mode into cards |
| D7 | GitHub token scope: readable or writable repositories (4 failing tests) | Readable for review, writable for delivery, enforced per operation; update tests and docs to match |
| D8 | The "Claude Code" typography that reads another vendor's installed fonts | Drop it; licence and brand risk, unrelated to the goal |
| D9 | Storing third-party credentials for page fills | Only with an explicit invariant decision; the password manager is disabled today on purpose |
| D10 | Paid media (ad spend watch, reports) in the CMO's scope | Read-only reporting first if yes; budgets always owner-approved |
| D11 | Browser identities per brand or client: plan limits and wording | Offer on higher plans as client separation, never as multi-account growth |
| D12 | Presence beyond Hush: Slack, owner-inbox connectors, capture from social posts | Start with the MCP surface (W4-04); revisit Slack after |
| D13 | Daily run caps per plan | Set numbers before W2-02 ships |
| D14 | One CMO with slots vs a group of specialist bots | One CMO with slots; groups are noisy and costly in Grok |
| D15 | Bot names in OS notifications | Off by default; fixed words and counts only |

---

## 11. Sources

Individual people's social posts are omitted, and every URL below is public. Pages marked † returned
403 or 402 during verification, so claims resting only on them are marked (unverified) above.

**Grok Bot (xAI and Cursor)**
- https://docs.x.ai/grok-bot/overview
- https://docs.x.ai/grok-bot/get-started
- https://docs.x.ai/grok-bot/bots
- https://docs.x.ai/grok-bot/computer-and-apps
- https://docs.x.ai/grok-bot/computers
- https://docs.x.ai/grok-bot/security
- https://docs.x.ai/grok-bot/security-faq
- https://docs.x.ai/grok-bot/identity-and-access
- https://docs.x.ai/grok-bot/approvals-security-and-privacy
- https://docs.x.ai/grok-bot/settings-and-notifications
- https://docs.x.ai/grok-bot/private-networks
- https://docs.x.ai/grok-bot/skills-routines-and-automations
- https://docs.x.ai/grok-bot/chat-and-collaboration
- https://docs.x.ai/grok-bot/files-and-results
- https://docs.x.ai/grok-bot/mobile
- https://docs.x.ai/grok-bot/tag-on-x
- https://docs.x.ai/grok-bot/team-bots
- https://docs.x.ai/grok-bot/teams-and-enterprises
- https://docs.x.ai/grok-bot/deployment
- https://docs.x.ai/grok-bot/use-cases
- https://docs.x.ai/grok-bot/faq
- https://docs.x.ai/grok-bot/troubleshooting
- https://x.ai/changelog/bot †
- https://x.ai/news/team-bots
- https://x.ai/bot/use-cases
- https://x.ai/bot/marketplace
- https://x.ai/bot/marketplace/marketing
- https://x.ai/bot/marketplace/product
- https://x.ai/bot/marketplace/from-grok-bot-team
- https://x.ai/bot/marketplace/bots/haggle-bot
- https://x.ai/bot/marketplace/bots/x-brief
- https://x.ai/bot/marketplace/bots/stalk-bot
- https://x.ai/bot/guides/grok-bot-for-marketing
- https://x.ai/bot/guides/grok-bot-for-performance-marketing
- https://x.com/bot/status/2093822274067706170 †
- https://x.com/bot/status/2095954887205138597 †
- https://x.com/bot/status/2100335532597502311 †
- https://x.com/bot/status/2108609764766908772 †
- https://cursor.com/help/grok-bot/plans
- https://cursor.com/help/grok-bot/secrets
- https://cursor.com/help/grok-bot/routines
- https://cursor.com/help/grok-bot/computer-recovery
- https://cursor.com/help/grok-bot/how-to
- https://cursor.com/help/grok-bot/connect-plugins
- https://cursor.com/help/grok-bot/agent-email
- https://cursor.com/help/grok-bot/faqs
- https://apps.apple.com/app/id6794501026
- https://github.com/DaizeDong/grokbot-cdp
- https://forum.cursor.com/t/anyone-used-grokbot-on-the-api-very-high-costs/169551
- https://forum.cursor.com/t/grok-bot-viewer-blank/171555
- https://forum.cursor.com/t/grok-bots-computer-is-stuck-on-starting-desktop-with-cant-reach-grok-bots-screen-attachments-wont-download-and-the-mobile-app-shows-send-after-reconnect-with-no-response/173788
- https://forum.cursor.com/t/grok-bot-route-traffic-through-this-computer-fails-for-split-horizon-internal-dev-hosts/172715
- https://forum.cursor.com/t/grok-bot-computer-use-agents-stall-and-fail-to-complete-simple-tasks/173037
- https://forum.cursor.com/t/grok-bot-computer-very-slow-high-cpu-steal-and-i-o-stalls-while-idle/173995
- https://forum.cursor.com/t/grok-bot-0-30-0-unusable-for-4-days-cant-reach-computer-stuck-previous-image-webhook-routines-still-burn-usage/170315
- https://forum.cursor.com/t/grok-bot-computer-will-not-boot-restore-keeps-copying-117gb-into-home-box-projects-ticket-t-g14112/173436
- https://forum.cursor.com/t/grok-bot-agent-computer-blocked-by-cloudflare-hcaptcha-on-suno-create-often-silent-fails/168082

**Grok Bot coverage and reviews**
- https://www.unite.ai/xai-launches-grok-bot-always-on-ai-teammates-with-their-own-cloud-computers/
- https://www.digitalapplied.com/blog/grok-bot-ai-teammates-launch-cloud-computer-2026
- https://cellcog.ai/blog/grok-bot-problems/
- https://cellcog.ai/blog/grok-bot-email/
- https://cellcog.ai/blog/is-grok-bot-worth-it/
- https://www.petervanhees.com/grok-bot-knows-when-to-stop/
- https://newfacedesign.com/blog/grok-bot-1password-agent-logins
- https://teslanorth.com/2026/09/24/grok-bot-features-voice-calls-1password/
- https://teslanorth.com/2026/09/18/grok-bot-voice-mode-desktop-mobile/
- https://4geeks.com/en/blog/ai-tools/grok-bot-news-and-updates
- https://composio.dev/content/guide-to-frok-bot
- https://composio.dev/content/top-grok-bot-skills
- https://composio.dev/toolkits/instagram/framework/grok-bot
- https://www.socialmediatoday.com/news/x-offers-free-api-credits-for-its-grok-bot/829138/
- https://www.socialmediatoday.com/news/xs-grok-bots-get-analytic-search-capabilities/832565/
- https://michaelheredia.com/blog/grok-bot-x-connector/
- https://9to5mac.com/2026/10/09/grok-bot-just-got-its-own-email-address-heres-how-to-claim-yours/
- https://9to5mac.com/2026/10/07/grok-bot-just-got-a-lot-smarter-thanks-to-anthropics-claude/
- https://thenextweb.com/news/grok-bot-claude-opus-midjourney-suno-musk
- https://runtimewire.com/article/grok-bot-online-shopping-stripe-link
- https://runtimewire.com/article/grok-bot-template-marketplace-haggle-procurement-agent
- https://www.basenor.com/blogs/news/grok-bot-template-marketplace-everything-you-need-to-know
- https://www.basenor.com/blogs/news/grok-bot-gets-its-own-email-address-and-scam-detection
- https://alphasignal.ai/news/xai-s-grok-team-bots-give-entire-teams-one-shared-ai-agent
- https://247wallst.com/investing/2026/10/13/spacex-just-rolled-grok-cursor-and-x-into-one-subscription-the-top-tier-is-200-a-month/
- https://finance.yahoo.com/technology/ai/articles/spacexsi-bundles-x-premium-grok-135019210.html
- https://propakistani.pk/2026/10/10/users-report-grok-secretly-lowering-weekly-usage-limits
- https://www.eesel.ai/blog/grok-bot-review
- https://www.eesel.ai/blog/grok-bot
- https://christopheralarcon.com/blog/what-is-grok-bot
- https://stealwhatworks.com/blogs/news/grok-bot-grow-x-account
- https://stealwhatworks.com/blogs/news/grok-bot-best-use-cases
- https://stealwhatworks.com/blogs/news/grok-bot-social-media-growth
- https://postiz.com/grok-bot/x
- https://postiz.com/grok-bot/instagram
- https://postiz.com/blog/grok-bot-3-x-accounts-69m-impressions-content-system
- https://grokbot.dev/marketplace/social-media/
- https://opentweet.io/blog/does-grok-post-to-x
- https://daviesmeyer.com/en/grok-bot-templates
- https://www.datacamp.com/blog/grok-bot
- https://avihacker.substack.com/p/grok-bot-gives-you-an-ai-chief-of
- https://www.blotato.com/blog/grok-bot-x-connector
- https://grokbotpulse.com/en/pulse
- https://squad.so/resources/grok-bot-use-cases
- https://www.aibuilderclub.com/blog/grok-bot-pricing
- https://www.salesforge.ai/blog/grok-bot-cold-email-automation
- https://sidsaladi.substack.com/p/grok-bot-use-cases-35-real-ways-people
- https://news.ycombinator.com/item?id=49261514
- https://creatoreconomy.so/p/grok-bot-team-14-best-bots-peng-zheng-lauren-tan
- https://flaviocopes.com/grok-bot/
- https://continuumcode.ai/guides/grok-bot-limits/
- https://madrobot.blog/2026/10/09/grok-bot-own-email-address-mail-grokbot/
- https://www.layer3labs.io/guides/grok-bot-teach-a-task
- https://latentdigitalsolutions.com/grok-bot-use-cases/
- https://aishiftnews.ca/news/grok-bot-s-x-connector-is-access-scaffolding-free-credits-are-not-a-license-to-auto-post/
- https://onemetrik.com/market-insights/grok-bot/
- https://grokbottemplates.app/use/x-growth/

**OpenAI dots (official)**
- https://learn.chatgpt.com/docs/dots
- https://learn.chatgpt.com/docs/dots/getting-started
- https://learn.chatgpt.com/docs/dots/computers-and-apps
- https://learn.chatgpt.com/docs/dots/tasks-and-memory
- https://learn.chatgpt.com/docs/dots/controls
- https://learn.chatgpt.com/docs/dots/channels
- https://learn.chatgpt.com/docs/enterprise/dots-admin-guide
- https://learn.chatgpt.com/docs/skills-and-plugins
- https://learn.chatgpt.com/docs/whats-new/dots-october-9-2026
- https://learn.chatgpt.com/docs/whats-new/devday-2026
- https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs †
- https://deploymentsafety.openai.com/gpt-6-astra
- https://developers.openai.com/blog/codex-as-a-platform
- https://developers.openai.com/api/docs/guides/tools-computer-use
- https://openai.com/index/introducing-the-agents-api/ †
- https://github.com/openai/codex/issues/49531
- https://github.com/openai/codex/issues/50407
- https://github.com/openai/codex/issues/50450
- https://community.openai.com/t/dot-s-computer-is-fantastic-persistent-vm-proper-remote-access-and-direct-chat-links-would-be-a-game-changer/1403240
- https://community.openai.com/t/dot-cloud-computer-lost-installed-apps-and-logins-should-state-persist/1402482
- https://community.openai.com/t/who-s-using-dots-are-they-connecting-the-dots-for-you/1402360
- https://community.openai.com/t/dot-repeatedly-reports-progress-but-fails-to-complete-tasks-or-clearly-disclose-that-work-has-stopped/1402528
- https://community.openai.com/t/dot-cloud-browser-stays-blocked-after-completed-manual-sign-in/1403535

**OpenAI dots coverage and reviews**
- https://techcrunch.com/2026/09/29/openai-launches-dots-its-bubbly-agentic-avatar/
- https://venturebeat.com/technology/openai-launches-dots-always-on-ai-agent-coworkers-and-chatgpt-space-where-they-can-collaborate-with-human-teams
- https://decrypt.co/376757/openai-agentic-chatgpt-work-signs-in-without-you
- https://decrypt.co/379584/openai-ai-agents-computers-devday-2026-everything-announced
- https://future-stack-reviews.com/chatgpt-dots-starter-tierb/
- https://www.datacamp.com/blog/openai-dots
- https://www.vellum.ai/blog/official-openai-dots-breakdown
- https://flaviocopes.com/openai-dots/
- https://www.theneuron.ai/explainer-articles/openai-dots-hands-on-review-herman/
- https://www.theneuron.ai/news/openai-devday-2026-chatgpt-is-becoming-an-ai-operating-system/
- https://9to5google.com/2026/09/29/openai-dots-agent/
- https://www.aiagentslibrary.com/blog/openai-dots-review/
- https://developer.tenten.co/openai-dots-agent-team-blueprint-reality-check
- https://dev.to/uehara/i-connected-chatgpt-dots-to-gmail-calendar-slack-and-notion-to-see-what-it-can-and-cant-do-13md
- https://www.thekeyword.co/news/openai-dots-marketing
- https://www.contentgrip.com/openai-dots-work-layer/
- https://promptslove.substack.com/p/openai-dots-just-dropped-7-marketing
- https://postiz.com/dots
- https://trypost.it/en/dots
- https://postqued.com/openai-dots
- https://www.upload-post.com/openai-dots-social-media/
- https://adaptlypost.com/blog/openai-dots-plugin-social-media-posting
- https://adaptlypost.com/blog/openai-dots-plugin-instagram-posting
- https://gptdot.net/getting-started/
- https://www.theslidefactory.com/post/openai-dots-review
- https://matthewbradford.com/writing/one-week-with-chatgpt-dots
- https://www.promptadvisers.com/openai-dots-review
- https://unexcitedneurons.substack.com/p/i-used-openai-dots-as-an-agent-swarm
- https://www.eesel.ai/blog/openai-dots-review
- https://www.eesel.ai/blog/dots-for-operations
- https://mostailabs.com/field-guide/openai-dots
- https://thenextweb.com/news/openai-dots-always-on-ai-agents-cloud-computers-devday
- https://tech.yahoo.com/ai/chatgpt/articles/openai-dots-grok-bot-tester-093953421.html
- https://aimoneylabjuliangoldie.com/blog/chatgpt-dots-vs-grok-bot/
- https://www.neoteo.com/en/openai-dots-review-website-and-video-tasks-worked-online-errands-hit-snags
- https://www.neoteo.com/en/a-reported-openai-dots-test-finds-useful-follow-up-and-a-hard-stop
- https://news.ycombinator.com/item?id=49896604
- https://every.to/vibe-check/vibe-check-dots-always-on-agents-in-chatgpt
- https://www.macstories.net/stories/hands-on-with-chatgpt-works-new-cloud-browser-feature/
- https://amplifying.ai/research/openai-dots-choose
- https://kingy.ai/blog/grok-bot-vs-openai-dots/
- https://www.wrightmode.com/blog/chatgpt-dots-vs-grok-bot-meta-muse-hermes
- https://www.orcarouter.ai/blog/openai-dots-first-week-reception
- https://www.aimarketingfocus.com/posts/openai-dots-for-marketers/
- https://americanbazaaronline.com/2026/10/01/openais-new-ai-agent-has-a-slow-morning-489182/

**Platform rules and APIs**
- https://docs.x.com/developer-guidelines
- https://docs.x.com/changelog
- https://docs.x.com/x-api/getting-started/pricing
- https://docs.x.com/x-api/posts/manage-tweets/integrate
- https://help.x.com/en/rules-and-policies/x-automation †
- https://www.linkedin.com/legal/user-agreement
- https://www.linkedin.com/help/linkedin/answer/a1341387
- https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api?view=li-lms-2026-04
- https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-api-migration-guide?view=li-lms-2026-06
- https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/plugins/share-plugin
- https://developers.facebook.com/docs/instagram-platform/content-publishing/
- https://developers.facebook.com/docs/instagram-platform/comment-moderation
- https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/private-replies.md
- https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy
- https://developers.facebook.com/docs/threads/overview
- https://developers.facebook.com/docs/threads/keyword-search
- https://developers.facebook.com/docs/threads/troubleshooting
- https://developers.facebook.com/docs/pages-api/posts
- https://transparency.meta.com/policies/community-standards/spam/
- https://developers.tiktok.com/doc/content-sharing-guidelines
- https://developers.tiktok.com/docs/en/content-posting-api-reference-photo-post
- https://www.tiktok.com/community-guidelines/en/integrity-authenticity †
- https://developers.google.com/youtube/v3/docs/videos/insert
- https://developers.google.com/youtube/v3/getting-started
- https://developers.google.com/youtube/v3/determine_quota_cost
- https://support.google.com/youtube/answer/3399767
- https://www.youtube.com/static?template=terms
- https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy †
- https://docs.bsky.app/docs/advanced-guides/rate-limits
- https://piunikaweb.com/2026/02/24/x-api-blocks-automated-spam-replies/
- https://piunikaweb.com/2026/05/28/x-suspend-accounts-ai-replies/
- https://piunikaweb.com/2026/03/14/x-users-report-wave-of-bans-for-inauthentic-behaviors/
- https://startupfortune.com/x-removes-42000-ai-reply-bot-accounts-and-the-warning-to-growth-marketers-is-impossible-to-ignore/
- https://commenty.ai/blog/linkedin-automation-bans-2026-comment-tools/
- https://techmymoney.com/2026/05/19/linkedin-ai-slop-automated-comments-crackdown/
- https://otterly.ai/blog/reddit-ban-geo-experiment/
- https://parsestream.com/guides/reddit-self-promotion-rules
- https://www.blotato.com/blog/ai-agent-social-media-ban-rules
- https://opentweet.io/x-automation-rules

**Growth evidence and AI-marketing peers**
- https://buffer.com/pricing
- https://buffer.com/resources/state-of-social-media-engagement-2026/
- https://buffer.com/resources/creator-growth-playbook/
- https://buffer.com/resources/threads-comments-engagement/
- https://buffer.com/resources/how-to-increase-linkedin-followers/
- https://okara.ai/pricing
- https://okara.ai/docs/llms.txt
- https://www.trustpilot.com/review/okara.ai
- https://tribechat.com/blog/okara-ai-cmo-review-2026-hype-or-paywall-real-test
- https://aisofting.com/okara-ai-review-privacy-chat-cmo-agent/
- https://www.prnewswire.com/news-releases/jasper-launches-end-to-end-geo-agent-for-enterprise-marketers-302800957.html
- https://www.hubspot.com/products/marketing/social-media-ai-agent
- https://blog.hootsuite.com/social-media-ai-tools/
- https://support.sproutsocial.com/hc/en-us/articles/42052737313549-Trellis-Sprout-AI-Agent-Overview-and-Best-Practices
- https://typefully.com/
- https://taplio.com/
- https://www.lately.ai/
- https://simplified.com/blog/product-updates/meet-riley-ai-marketing-agent
- https://posteverywhere.ai/
- https://posteverywhere.ai/blog/best-ai-agents-for-social-media
- https://github.com/gitroomhq/postiz-app
- https://peec.ai/
- https://ahrefs.com/blog/new-features-may-2026/
- https://later.com/blog/top-influencer-trends-2026-how-brands-should-respond/
- https://manus.im/docs/features/cloud-browser
- https://manus.im/blog/manus-browser-operator
- https://manus.im/docs/features/wide-research
- https://www.lindy.ai/blog/lindy-3-0
- https://support.claude.com/en/articles/12012173-get-started-with-claude-in-chrome
- https://claude.com/docs/cowork/guide/dispatch

**Agent speed and infrastructure**
- https://arxiv.org/html/2609.40284v1
- https://arxiv.org/abs/2506.16042
- https://browser-use.com/posts/speed-matters
- https://browser-use.com/posts/firecracker-browser-infra
- https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool
- https://claude.com/blog/prompt-caching
- https://docs.stagehand.dev/v3/best-practices/caching
- https://www.skyvern.com/docs/developers/features/code-caching
- https://docs.selkies.io/latest/design
- https://www.qawolf.com/blog/live-streaming-test-runs
- https://www.kernel.sh/docs/browsers/standby
- https://docs.browserbase.com/features/contexts
- https://docs.e2b.dev/sandbox/persistence
- https://e2b.dev/docs/faq/calculate-sandbox-price
- https://www.daytona.io/pricing
- https://github.com/e2b-dev/desktop
- https://www.nngroup.com/articles/impressions-chatgpt-agent/
