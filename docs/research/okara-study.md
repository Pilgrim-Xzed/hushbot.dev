# Okara AI study — bringing its agents into the CMO bot (2026-10-11)

What Okara AI (https://okara.ai/) is today, what people say about it, what each of its ten
agents really needs from the platforms it touches, and a plan for Hush to ship all ten
inside the CMO bot and come out ahead. Four researchers read the public site, docs and
third-party coverage and audited this codebase; three designers proposed architectures; a
judge merged them; a critic re-verified the integration, pricing and codebase claims against
live pages and `origin/dev`. No Okara account was used. Vendor numbers are marked as such;
"unverified" marks anything no fetched page confirmed. Nothing here is customer content.

Companion documents: `docs/cmo-product-map.md` (the earlier functional comparison),
`docs/bot-templates.md` (the CMO template contract).

## 0. Summary

- Okara is a URL-in, feed-out drafting product: one onboarding crawl writes four strategy
  documents, ten channel agents drop daily draft cards into an "Agents Feed", and the owner
  clicks Post, Publish or Copy. Despite "autopilot" copy, Reddit and Hacker News are
  copy-paste, X and LinkedIn are immediate one-click posts with no scheduling, no replies, no
  analytics readback and no learning from edits; only articles (WordPress, Webflow, Framer) and
  metadata fixes ship without a human. One website per subscription ($129 Lite / $249 Pro,
  plus credits whose own prices exceed the advertised minimums). No API, webhooks or MCP.
- Its reputation splits: breadth, GSC/GA grounding, the GEO agent and the human gate are
  praised; generic drafts (a public "psychopath" tweet and a self-promo tweet from a
  customer's account), Reddit ban risk, three price changes in six months, credit opacity
  and billing/cancellation failures (Trustpilot 2.4/5) are the recurring complaints.
- Hush already has what Okara lacks: a sandboxed computer with the owner's own signed-in
  browser, an email inbox and virtual cards per bot, versioned Spaces, scheduled tasks,
  sub tasks, review cards and now auto-approve. What it lacks is the execution layer:
  verified connections, publishing with receipts, measurement, media, creator data.
- The plan: every Okara agent becomes a **skill on the one CMO bot**, run from **five
  staggered daily schedule slots**, writing to a **durable item ledger** whose receipts and
  24h/7d/30d checks feed a **Feed** view. Code measures, the model decides. Phase 1 ships in
  about six weeks with no new vendor (handoffs with receipts, Reddit through the owner's own
  IP, crawl/audit/watch jobs); Phase 2 adds the Connections hub and the first API adapters
  (Google, X, LinkedIn, GitHub, WordPress, Webflow, Ghost); Phase 3 adds AI-visibility
  sweeps, video, creators and an MCP surface.
- Honest cost picture at Okara-parity volume, per owner per month: third-party fees roughly
  $40–100 without AI-visibility sweeps, $250–300 with 100 prompts on five engines at three
  samples, plus model tokens ($30–45 on the default gateway model, $200–350 on a frontier
  model) and sandbox compute ($10–25). Pricing is an owner decision (§6).

## 1. Okara, as it is today

### Company and public numbers

- Legal entity StreamOye Pte Ltd (site footer), Singapore; coverage also names Okara
  Technologies, Inc. Founder and CEO Fatima Rizwan; co-founder Sree Ratan Tej. Team of four
  shipping 6–7 production deploys a day, ~4B tokens/day through the Vercel AI Gateway
  (https://vercel.com/blog/how-okara-runs-cmo-agents-for-120000-companies-on-vercel, vendor
  case study). Peak XV lists it as a Surge 07 seed company under the old Metaschool slug,
  so the AI CMO is a pivot (https://www.peakxv.com/companies/okara); a Caplight "$12M total"
  figure conflicts with its own fields and is unverified.
- Origin: a privacy-first chat workspace over 20–30 open-source models (beta Dec 2025).
  Reddit Agent on Product Hunt 2026-01-06 (#4 of the day, 281 upvotes, reviews 3.0/5). AI CMO
  launched 2026-03-16 at $99/month; v2 on 2026-08-17 added custom GEO prompts, landing pages,
  product content, cover images, a Design Guide and a Content Strategy document.
- Scale claims, vendor-sourced: "120,000+ businesses", "100,000+ users", a launch video with
  13–14M views. No independent benchmark exists.
- Case studies are all vendor-published (Lovie +56% average position, Qlero impressions 565 →
  4,826 and citations 4/20 → 14/20, HeMed +56% sessions).

### Product model

- One URL in (top-level domain or one path level). The crawler reads the homepage, pricing
  page and sitemap-discoverable public pages. Setup 3–8 minutes.
- Four panels: Terminal (live log), Company (profile plus four generated documents: Product
  Information, Marketing Strategy, Competitor Analysis, Brand Voice; "Website Refresh"
  regenerates them, once per 24h), Analytics (SEO health, Technical, Traffic from GA4/GSC,
  Links, GEO), Agents Feed (ten card types; actions Post, Copy, Publish, Mark as done,
  Archive; per-agent "Writing Instructions"), plus Talk to AI CMO (chat with a daily
  rundown; also over WhatsApp and Telegram, each message billed in credits).
- Review flow: "every post requires you to click Publish or Post"; the exception is the
  Writer with a CMS connected, which publishes "with no manual step".
- Cadence: cards daily, channels "monitored every 6 hours", daily digest email on paid
  plans. No "run now".
- Credits: Free 5 one-time; Lite and Pro 2,000/month, no rollover; article 18, SEO/GEO
  analysis 10, HN post 9, Reddit 8, LinkedIn 7, X 5, image 5, UGC video 60 (the UGC page
  shows 120 for a 12-second 720p clip); top-ups $45/860 to $180/4,600; at zero, scheduled
  runs pause (https://okara.ai/docs/credits.md).
- Multi-project: paid only, billed per additional site, nothing shared between projects.
  Team sharing by invite link, no roles. 17 UI languages per account. No API, webhook, MCP,
  Zapier or Slack page in the docs index (https://okara.ai/docs/llms.txt).
- A public "skills" library of 79 markdown playbooks (Writer 42, SEO 16, GEO 6, Growth 6, X 3,
  Influencer 2, LinkedIn 2, Reddit 1, HN 1) presented as "the exact methodology" the agents
  use (https://okara.ai/skills). A useful map of what each agent is prompted to do.

### Pricing (https://okara.ai/pricing, https://okara.ai/docs/plans.md)

| Tier | Price | Unlocks |
|---|---|---|
| Free | $0 | Site analysis, Product Information and Marketing Strategy docs, 30-day plan, homepage-only SEO/GEO recommendations, SEO/Technical/Traffic tabs, chat, 5 one-time credits |
| Lite | $129/mo or $1,290/yr | Competitor Analysis and Brand Voice docs, sub-page audits, Backlinks and GEO tabs, GEO up to 15 prompts, X agent (≥30 drafts/mo), Influencer, Coding (GitHub PRs), team sharing, multi-project, 2,000 credits |
| Pro | $249/mo or $2,490/yr | Reddit, Writer (≥30 articles/mo), LinkedIn (≥30/mo), Hacker News, UGC (≥30 drafts/mo), auto-publish to WordPress/Webflow/Framer, one-click post to X and LinkedIn, 2,000 credits |

Influencer campaigns add a 10% commission funded upfront through Stripe. Subscriptions are
non-refundable except for a demonstrated bug, after scheduling a call
(https://okara.ai/refund-policy). The agency ladder prices each client site at $129 down to
$78 for the fifth. Pricing has changed three times in six months.

### Agent by agent

| Agent (plan) | Verbatim claim | What the docs say it does | Human step | Needs | Weak spot |
|---|---|---|---|---|---|
| Reddit (Pro) | "Ban-safe, on autopilot." | Scans daily, picks subreddits, drafts one reply per thread card | Copy, paste, post yourself; "no direct Reddit integration for posting" | nothing | No account link, no reply monitoring, no attribution |
| SEO (all) | "2 ready-to-ship fixes every day" | 6-hourly audit; on-page issues, keyword gaps, CWV, robots/sitemap/llms.txt; fixes routed to one-click CMS (WordPress/Webflow), GitHub PR or manual | Click Fix, merge PR, or do it | WordPress/Webflow for one-click, GitHub for PRs | No rank tracking; backlink and SERP sources unnamed; structural fixes manual |
| GEO (all; tab paid) | "cited in ChatGPT and Google AI Overviews" | 0–100 score, up to 15 tracked prompts, per-engine breakdown, fix cards, llms.txt | Apply snippets | nothing | Method, weights and cadence undisclosed; engine list differs by page |
| X (Lite) | "review, schedule, and post to X in one click" | Daily tweet drafts; Post button after OAuth; "Your edits don't affect future drafts" | Click Post (immediate) | X OAuth | No scheduling, replies, analytics or learning |
| Articles Writer (Pro) | "written and published to your site on autopilot" | Six article types, 800–2,000 words, OG image; roadmap from keyword and citation gaps; publish or draft | None when auto-publish is on | WordPress, Webflow, Framer | No internal linking, no updating posts, no Wix/Sanity/HubSpot docs |
| LinkedIn (Pro) | "posts and long-form articles every day — review, schedule, and publish" | Founder-voice text posts; Publish is immediate; profile by default | Click Publish | LinkedIn OAuth | No scheduling, articles, images, comments or analytics |
| Hacker News (Pro) | (no landing page) | Three Show HN variants, 80–150 words, timing advice | Submit yourself | nothing | Thinnest agent; no monitoring in current docs |
| UGC (Pro) | "AI UGC-style videos for TikTok, Reels, and Shorts" | Brief → aspect/resolution → generate (≤10 min) → download MP4 | Review and download | nothing (TikTok "Soon") | 720p ceiling, model unnamed, two credit prices for one clip |
| Coding (Lite) | "opens a pull request daily… Nothing merges without your approval." | GitHub App, one repo per project; JSON-LD, canonical, meta, sitemap, llms.txt, head tags as PRs | Review and merge | GitHub App | Metadata scope only; one repo; no CI awareness |
| Influencer (Lite) | "from brief to payout. No agency." | Brief → scored shortlist → fund via Stripe → agent emails creators → tweet/thread deliverables → approve or refund; auto-approve after 48h | Approve shortlist and submissions | Stripe built in; X creators only | 10% commission; no cancellation after acceptance; closed creator pool |

Link Broker and YouTube agents are "Soon".

### Where it is thin

1. "Autopilot" is copy: outside article auto-publish and CMS metadata fixes every output ends
   in a human click, and the two hardest channels are copy-paste.
2. Outbound only: no replies, mentions, comments or post performance come back in; edits do
   not change future drafts.
3. The credit math does not cover the advertised minimums (by its own prices, 30 UGC clips
   plus 30 articles with images plus 30 LinkedIn plus 30 X posts is 2,850 credits against
   2,000).
4. Projects share nothing and each costs a subscription; language is per account.
5. Closed box: no API, webhooks or MCP.
6. Docs and marketing disagree on basics (4 vs 5 strategy docs, engine lists, which plan gets
   one-click posting, a 404 HN agent page, a leftover "Max plan").
7. CMS coverage is narrower than the logo wall; one-click SEO fixes exist only for WordPress
   and Webflow.
8. Data sources and scoring methods are undisclosed; keyword rank tracking is absent.
9. Influencer and UGC are early: X-only creators with a commission, 720p download-only clips.
10. Evidence is vendor-published; launch-month reporting cites generic drafts, loops and
    unstable integrations.

## 2. Market and reputation

**Praised:** breadth in one daily queue (the blank-page problem goes away); drafts grounded
in the owner's GSC and GA4 data; the GEO agent as the real differentiator; the coding agent's
reviewable PRs; the human gate ("it keeps me in the loop, not auto-spam"); the price-vs-agency
math for bootstrapped founders.

**Complained about:** generic drafts that need real editing (Masters' Union's account tweeted
that a prospective student was a "psychopath" and separately promoted Okara in the customer's
voice, https://unionpress.beehiiv.com/p/ai-replacing-marketers); Reddit/HN ban risk in every
review, answered by making Reddit manual; a paywall before the first output on the free tier;
three price changes in six months and credit opacity; billing and cancellation failures with
no company replies (Trustpilot 2.4/5, 88% one-star, https://www.trustpilot.com/review/okara.ai);
"AI CMO" overstating a drafting tool; one site per subscription; a "soon" roadmap. Organic
discussion is thin: the buzz lived on X and in affiliate review blogs.

**Who else is here.** Full-stack rivals: Runlo ($65/$99, adds LinkedIn prospecting, draft-only),
Jam/Spreadjam (articles as GitHub PRs, AEO tracking on six engines, ~$299), Enrich Labs
($39–$199, actually publishes, paid ads, MCP), Vibiz ($79 for five brands, posts to 11 networks),
Averi ($99, unlimited drafts, CMS auto-publish), NoimosAI (per-seat), Search Atlas OTTO ($99–$999,
applies fixes on the site through its script), Ranked AI ($99 per site, humans publish),
Ahrefs Agent A (opened a PR and re-crawled to confirm the fix; API and MCP on all plans),
CrewClaw (self-hosted, any model). Channel specialists: ReplyGuy and ReplyAgent (Reddit;
ReplyAgent refunds 70% if a comment is removed at its 24/48h check), Supergrow and Taplio
(LinkedIn), Otterly ($29 for 15 prompts, $189 for 100) and AthenaHQ (free tier, five engines)
for AI visibility, Creatify and Arcads for UGC video.

### What "better than Okara" must mean

Each bar is testable; Okara's baseline is in parentheses.

1. **Publishes with a receipt.** Every approved item goes out through a verified connection
   or the owner's own session and comes back with an opaque remote id, a timestamp and
   24h/7d/30d liveness checks that log removals. (Reddit manual; CMS only; no removal
   tracking.)
2. **Several products in one plan**, each with its own brief, voice and ledger, at a flat
   price. (One site per subscription.)
3. **A number per item**: sessions, impressions, replies or citations against a 30-day
   baseline, from the owner's own GSC/GA4 and `utm_campaign=<itemId>`. (Activity minimums.)
4. **Drafts that pass a voice gate**: a Voice page grown from the owner's edits, a
   deterministic lint, an independent critic; the edit-free approval rate is visible.
   (Edits do not affect future drafts.)
5. **Community safety by design**: the subreddit's rule on the card, caps, cooldowns, an
   account-age and karma gate, a disclosure line, the owner's own IP, one item at a time.
   (Warnings in every review; "post it yourself".)
6. **Flat, predictable pricing**: no credits, printed caps, cancel in-app, a refund window
   without a demo call. (Trustpilot driven by billing.)
7. **Auditable privacy**: no identity columns, tokens as ciphertext the owner can revoke, a
   published list of outbound hosts per adapter. (No SOC 2, no data-flow page.)
8. **An open surface**: API, MCP server and webhooks on approve and publish. (None.)
9. **AI visibility at 100 prompts across five engines with variance** and a fix queued for
   each lost citation. (15 prompts on $129.)
10. **The free tier finishes**: a cold site reaches real drafts before any paywall. (Usage
    wall before analysis in a public test.)

## 3. Integrations: what each agent really needs

Researched 2026-10-11 from primary vendor pages; reddit.com, redditinc.com, help.x.com and
openai.com/policies blocked the fetcher, so those rows lean on mirrors and are marked. "Browser"
always means Hush's sandboxed Chromium under the owner's own signed-in session, with a review
card before any write. Ranks: 1 = preferred path.

### Reddit

Self-service Data API access closed on 2025-11-11 under the Responsible Builder Policy;
commercial use needs an agreement with no published price (r/redditdev mirror, unverified).
Reddit prohibits creating accounts by automated or agentic means (r/RedditSafety mirror). A
third-party index of 250 subreddits (updated 2026-09-24) finds 52.8% prohibit AI content and
3.6% require disclosure (https://www.redditapis.com/blogs/subreddit-ai-rule-index-2026).

| Path | Gives | Cost | Owner setup | Risk | Rank |
|---|---|---|---|---|---|
| Manual handoff (Okara's model) | Draft plus deep link; owner pastes | $0 | none | none | 1 (default) |
| Browser, owner-signed-in, one item at a time | Read any thread; post an approved comment from the owner's account and IP | compute | sign in once on the Hush computer | User Agreement wording unverified; subreddit AI bans; account-age and karma gates | 2 (opt-in) |
| Official Data API | Monitoring at scale; posting as the owner | contract, price unpublished | one OAuth click once Hush is approved | approval uncertain since 2025-11 | 3 (apply anyway) |

### X

Pay-per-use API (https://docs.x.com/x-api/getting-started/pricing): post $0.015, post with a
URL $0.20, post reads $0.005, owned reads $0.001. The Developer Policy requires "express and
informed consent" before posting for someone; authentication alone is not consent; duplicate
or substantially similar automated content across accounts is spam
(https://docs.x.com/developer-terms/policy). Access tokens last two hours; a refresh token
needs `offline.access`. Web intent for handoff: `https://x.com/intent/tweet?text=` (280
characters including `url`; no threads).

| Path | Cost at 30 posts/mo | Owner setup | Risk | Rank |
|---|---|---|---|---|
| Official API v2, OAuth 2.0 PKCE (`tweet.read tweet.write users.read offline.access`) | $0.45, or $6.00 if every post carries a URL | Connect once | low when each post is approved on a card | 1 |
| Manual handoff via intent URL | $0 | none | none | 2 |
| Browser posting | compute | sign in | Automation Rules; aggressive headless detection | do not ship |

### LinkedIn

Member posting is self-serve: "Share on LinkedIn" grants `w_member_social`, `POST /v2/ugcPosts`
(id returned in `X-RestLi-Id`) or `POST /rest/posts`; 150 requests/day per member. Tokens last
60 days and cannot be refreshed programmatically without partner status; the member repeats
authorization over an HTTPS redirect. Company Pages need the Community Management API: a
registered legal organization, verified business email, legal name and address, a privacy
policy, Page super-admin verification, a narrated screencast for the Standard tier; a rejected
app cannot reapply. Reading a member's own post analytics (`r_member_social`) is restricted.
Social activity may be stored at most 48 hours, profile data 24 hours. User Agreement 8.2 bans
bots, scrapers and browser plugins.

| Path | Cost | Owner setup | Risk | Rank |
|---|---|---|---|---|
| Share on LinkedIn (profile) | $0 | one OAuth click, repeated every 60 days | low | 1 |
| Community Management (Pages) | $0 | Hush passes vetting; owner holds a page role | weeks to months of review | 2 |
| Manual handoff | $0 | none | none | 3 |
| Browser | compute | sign in | banned by UA 8.2 | do not ship |

### Hacker News

Read APIs only: Firebase (`/v0/item/{id}.json`, no auth, no rate limit stated,
https://github.com/HackerNews/API) and Algolia search (`hn.algolia.com/api/v1/search`, no
auth). No write API exists. Guidelines bar using HN primarily for promotion. Reads: APIs.
Writes: handoff only, never automated.

### SEO

Google Search Console API (`webmasters.readonly`; 1,200 queries/minute per site) and GA4 Data
API (`analytics.readonly`; 200,000 tokens/day per property) are free with the owner's OAuth.
An OAuth app in "Testing" issues refresh tokens that expire in 7 days; an unverified production
app is capped at 100 users, and verification needs a homepage, privacy policy and demo video.
PageSpeed Insights works with or without a key (quota numbers unverified). Lighthouse runs in
the Hush computer's Chromium. Keyword volume: DataForSEO $0.06 per task of up to 1,000 keywords,
$50 minimum deposit; Google AI Mode SERP $0.0012/page. Semrush and Ahrefs API access is tied to
expensive plans. WordPress one-click meta fixes need more than `POST /wp/v2/posts`: Yoast and
RankMath fields are protected meta, exposed only through a helper plugin.

| Path | Cost | Owner setup | Rank |
|---|---|---|---|
| GSC + GA4 via owner OAuth, read-only | $0 | one consent | 1 |
| Crawl and audit in a job, Lighthouse in the sandbox | compute | none | 1 |
| PageSpeed Insights / CrUX | $0 | optional key | 2 |
| DataForSEO (BYO or Hush-paid) | ~$2/mo at 30 tasks | paste key | 2 |

### GEO / AI visibility

Measurement means running a tracked prompt set on each engine and diffing the cited URLs over
time; cited domains churn 40–60% a month (Profound), so single snapshots mislead. Official
prices: Anthropic web search $10 per 1,000 searches plus tokens; OpenAI web search $10 per
1,000 plus an 8,000-token block per call on mini models; Gemini grounding 5,000 requests/month
then $14 per 1,000 on the paid tier (the free tier says "not available"); Perplexity answers
with citations need the Agent or Sonar API ($5–12 per 1,000 plus tokens; the $5 Search API
returns ranked results, not answers); Google AI Overviews only through SERP scrapers (SerpApi
needs two calls per prompt, $25 per 1,000 searches, or DataForSEO LLM Responses). Consumer
sites are off limits for automation (OpenAI and Google terms).

At the plan's defaults (15 prompts daily plus 100 weekly, three samples, five engines) each
engine runs about 2,650 calls a month: roughly $216 in search fees plus $30–80 in tokens,
about $250–300 per owner-month; at one sample about $100 plus tokens. The owner sets samples
and engines; the AI visibility page shows the estimate.

### Articles → CMS

Every CMS row is self-serve: WordPress Application Passwords (`POST /wp/v2/posts`; HTTPS
required; the authorize flow hands credentials back in the `success_url`, see §4),
WordPress.com OAuth2 (`posts media`; expiry unverified, re-authorize on 401), Webflow (site token
or OAuth with `cms:write`; `isDraft`; site publish once a minute), Ghost Admin (JWT, 5-minute
expiry), Framer Server API (free during open beta), Shopify GraphQL `articleCreate`, Notion
(`POST /v1/pages`, 100 blocks), Wix draft posts, Sanity mutations, Markdown in a repo via PR. Any
CMS without an API: the owner's signed-in browser pastes from the Space page.

### Coding (GitHub pull requests)

GitHub App with Contents: write, Pull requests: write, Metadata: read; installation tokens
expire after one hour; install on selected repositories. Fine-grained PATs are the fallback;
OAuth apps with `repo` are over-privileged. Ahrefs Agent A sets the bar: re-crawl to confirm the
fix and attach evidence to the PR.

### UGC video

Sora's API shut down 2026-09-24. Self-serve paths: Veo 3.1 via the Gemini API (Lite 720p $0.05/s,
Fast $0.10/s, Standard 720p/1080p $0.40/s, with audio), Runway developer API ($0.01 per credit;
`gen4_turbo` $0.05/s, `veo3.1_fast` $0.15/s with audio), Higgsfield (Kling 2.5 $0.042/s,
Kling 3.0 $0.112/s), Luma Ray3.2 (5 s at 720p $0.30). HeyGen avatar and Arcads actor pricing
unverified and sales-led. Thirty 8-second clips: $10 (Kling 2.5) to $96 (Veo Standard 1080p).
TikTok and Instagram publishing need app audits; handoff for now.

### Influencer

Discovery: YouTube Data API is free (`search.list` 100 calls/day); influencers.club is
self-serve (~$0.25 per enriched profile, Pro from $208/mo); Modash starts at $16,200/year,
Upfluence and HypeAuditor are sales-led; TikTok's marketplace API is partner-only. Outreach:
AgentMail's send endpoint (`POST /v0/inboxes/{inbox_id}/messages/send`) from the bot's own
inbox. Outreach is commercial email under CAN-SPAM: a valid postal address, an honoured opt-out
and ad identification are required (penalties up to $53,088 per email). Contracts: DocuSeal
(self-hosted free, cloud $0.20 per signed document). Payment: Hush's virtual cards with a cap,
or Stripe Connect ($2 per active account plus 0.25% + $0.25 per payout).

### Third-party cost at Okara-parity volume (per owner, per month)

| Agent | Okara quota | Hush third-party cost | Notes |
|---|---|---|---|
| X | 30 posts | $0.45–6 | $0.20 per post with a URL |
| LinkedIn | 30 posts | $0 | profile; Pages after review |
| Reddit, HN | drafts | $0 | handoff or owner's browser; read APIs |
| SEO | daily audit | $0–2 | Google APIs and Lighthouse free; DataForSEO for volume |
| GEO | 15 prompts | $100–300 | by samples and engines; Gemini paid tier after 5,000 free |
| Writer → CMS | 30 articles | $0 | all CMS APIs free |
| Coding | PRs | $0 | GitHub App |
| UGC | 30 drafts | $10–96 | Kling cheapest, Veo 1080p priciest |
| Influencer | campaigns | $0–208 | YouTube free; influencers.club Pro $208 |
| Model tokens | | $30–45 on `mimo-v2.6-pro` ($0.43/$0.87 per M); $200–350 on a $3/$15 model | 60–90M input tokens at the budgets in §4, estimated |
| Sandbox compute | | $10–25 | E2B $0.33/hour for 4 vCPU/8 GiB; 1–2.5 h/day with the morning batch and the 30-minute idle stop |

## 4. The plan

Worktree facts below were verified read-only on branch `codex/cmo-bot-template` (HEAD
`7983a0f`) and re-checked against `origin/dev` (`bc9d0d6`). The critic's corrections are
folded in; where a number changed, the corrected one is here.

### 4.0 Sprint 0: land the base

This branch is 28 commits behind `origin/dev` and carries the CMO template, the review cards,
the app-request catalog, the composer controls and the document bar that `dev` does not have
(103 files, +10,284/−1,510 in contracts, core, api, desktop, infra and docs). `dev` meanwhile has
the owner-Mac relay (`apps/egress/src/relay.ts`, `apps/desktop/src/link-protocol.ts`,
`packages/core/src/egress-grant.ts`), desktop bots browsing through the workspace Mac by
default, and the branding work. Sprint 0 (about a week) lands this branch on `dev`, merges the
human-check handoff (`070df56`, Reddit and X sign-ins hit Cloudflare and hCaptcha), and
re-verifies every file reference below before Sprint 1.

### 4.1 Agent model

**Each Okara agent is a skill on the one CMO bot of a product.** Not a bot (burns plan slots,
splits the Space, multiplies screens), not a workflow (prompt text with no state), not a
schedule (a cadence, not a method).

- `packages/contracts/src/skills-catalog.ts` gains ten `SkillId`s: `seo`, `geo`, `reddit`,
  `hacker_news`, `x`, `linkedin`, `articles`, `site_fixes`, `ugc_video`, `influencer`.
  `product_marketing` stays the orchestrator playbook (brief, plan, results, routing, the
  conventions the channel skills share). Descriptions ≤110 chars; channel skills set
  `starter.space: null` so adding one outside the template never creates a stray Space.
- `packages/contracts/src/bot-templates.ts`: `skillId` becomes `skillIds: readonly SkillId[]`
  plus `pages: readonly StarterPage[]`; `packages/core/src/bot-templates.ts`
  `retryBotTemplateSetup` commits all skills and pages in the one existing
  `repos.bots.completeTemplateSetup` transaction; memory and Prisma repos, an additive
  `packages/db/prisma/upgrades/*.sql`, a PGlite test. The `marketing` gate in `executor.ts`
  stays keyed on `product_marketing`, which the bundle always includes.
- **Five schedule slots, not ten**, leaving five of `SCHEDULES_PER_BOT_MAX = 10` for the owner.
  Each slot is an entity whose instruction is composed from the channel skills enabled in it
  and regenerated when the plan changes (confirming `reddit` without `hacker_news` must not run
  HN instructions): `Measure` 07:00 daily (low, no computer, fresh start), `Search` 07:30
  daily (seo + geo; medium), `Communities` 08:00 daily (reddit + hacker_news; medium;
  computer on), `Social` 08:30 daily (x + linkedin; low), `Content` Tue/Thu/Sat 09:00
  (articles; high). Each owner gets a minute offset inside the slot window (hash of the user
  id) so one time zone's owners do not all boot at 08:00. `site_fixes`, `ugc_video` and
  `influencer` are not scheduled: findings or the plan create items, and the owner starts
  them from the Feed or chat.
- **The plan card turns channels on.** `confirm` on a `plan` card is already server-validated
  in `packages/core/src/marketing-answer.ts`; one server-side effect is added: each confirmed
  channel that names a channel skill creates or enables that skill's slot in the owner's time
  zone (the `marketingAnswer` RPC gains the optional `timeZone` that `skills.add` already
  takes). Deselecting a channel on a later plan disables it. The model never creates
  schedules; the owner's confirmation does. `MARKETING_CHANNELS_MAX` rises from 3 to 8 for
  CMO plan cards so one plan can enable the full set.
- **Sub tasks** (`packages/core/src/delegate-tool.ts`) stay the fan-out inside attended runs in
  Phase 1. Phase 2 lets a scheduled run delegate children that inherit `scheduled: true`, a
  split step budget and no owner-facing tools.
- **Scheduled runs cannot ask.** They write items (§4.3) and pages. Every decision happens in
  chat or on the Feed.

**Shared product context** is the template Space, already pinned per run. Pages with stable
H2 headings: Product brief (gains `## Summary` ≤1,500 chars), Campaign, Results, **Voice**
(`## Learned from your edits`, `## Never say`), **Site snapshot** (per-URL title, meta, H1,
canonical, schema and link hash; `## Changed since last run`), **Search**, **AI visibility**,
**Communities** (watchlist, rules cache, cooldown log, `## Instructions`), **Social**
(`## Instructions`), **Articles/<title>** child pages, **Fixes**, **Media**, **Creators**
(contact details and the owner's postal sender address live here only, never in a column or a
log), **Competitors**. Okara's per-agent "Writing Instructions" are `## Instructions` sections
the owner edits in the Space editor. `packages/core/src/instructions.ts` injects the
`## Summary` digest once per run, replacing a 20,000-character `page_read`.

### 4.2 Per agent

Receipts are `MarketingItem` rows (§4.3). "Handoff" means copy plus a deep link plus an "I
posted it" URL field; the item still gets liveness checks.

| Agent (Okara baseline) | Skill, slot | Automated, no owner | Reviewed | Path Phase 1 → later | Done = receipt |
|---|---|---|---|---|---|
| **SEO** (one-click only on WordPress/Webflow) | `seo`, Search | Jobs `site.crawl` (sitemap, robots, llms.txt; ETag and lastmod aware; ≤200 URLs), `site.audit` (title, meta, H1, canonical, OG, JSON-LD, alt, broken links); later `analytics.pull` (GSC, GA4) and `cwv.pull` (PSI) | `fixes` card: path, before, after; apply via cms, pr or manual | P1 audit from the snapshot, manual fix text. P2 `CmsPublisher.updateMeta` (WordPress needs a small companion plugin for Yoast/RankMath fields), `RepoProvider` PR, GSC and GA4 read-only OAuth, optional DataForSEO | `fix` item `published` with a CMS post id or PR number; the next audit shows the delta on that URL |
| **GEO** (15 prompts, method undisclosed) | `geo`, Search | P1 structural readiness only (llms.txt, FAQ schema, answerable headings), labelled as such. P3 `geo.sweep` through `AnswerEngine` adapters at owner-set prompts, engines and samples | `fixes` for site changes; `publish` for commissioned articles | Gemini grounding (paid tier after 5,000 free), Anthropic, OpenAI, Perplexity Agent API, DataForSEO LLM Responses or SerpApi for AI Overviews; consumer sites only for owner-triggered spot checks | A citation diff shows a prompt moving from not cited to cited after the item shipped; `citations` recorded at 7d/30d |
| **Reddit** ("autopilot" yet "post it yourself") | `reddit`, Communities | Reads via `old.reddit.com` and `.json` **through the owner's own Mac** (the relay on `dev`); when the Mac is offline the run records `skipped` and the Feed says "Mac offline, Reddit skipped" (static egress may serve reads, never posts); subreddit rules read first; ≤2 drafts/day, ≤1 per subreddit/day, 6h cooldown; refuse accounts <30 days or <100 karma; the rule text on the card | `publish` item with `rule` ≤300 chars; path `handoff` (default) or `browser` (owner opt-in, one item at a time from the owner's own session, ToS caveat shown once) | P1 as described. P3 Data API only if Reddit grants an agreement | Comment id parsed from the pasted or observed URL (`postId/commentId`); `reddit.watch` re-reads at 24h/7d/30d and marks `removed`; new replies become `reply` items |
| **Hacker News** (no write API) | `hacker_news`, Communities | `hn.watch` job via Algolia and Firebase; three Show HN variants, first comment, timing | `publish`, path `handoff` only | never automated | Item id from the pasted URL; points and comments at 24h/7d; comments become `reply` items |
| **X** (immediate Post; edits do not affect drafts) | `x`, Social | Drafts from Voice, Campaign and what shipped; link posts flagged with cost; lint blocks identical text across two products' accounts | `publish` with `scheduledFor` and `costCents` | P1 handoff via the intent URL (one intent per thread part). P2 `SocialPublisher` x, OAuth 2.0 PKCE; refresh under a per-connection lock so `verify` and `publish.deliver` never race; the approval card is the "express and informed consent". Never browser-post | `remoteId` = post id, URL derived; `measure.item` reads impressions and replies at 24h/7d/30d |
| **LinkedIn** (immediate publish) | `linkedin`, Social | Founder-voice drafts | `publish` | P1 copy handoff. P2 Share on LinkedIn (`w_member_social`), `Connection.expiresAt` at 60 days with a Feed nudge at T−7 and items degrading to handoff at expiry; Pages after Community Management review. Never browser | `remoteId` = post URN, URL derived; metrics owner-supplied until `r_member_social`; LinkedIn-sourced items store counts only and purge within 48 hours |
| **Articles Writer** (auto-publish, no internal links) | `articles`, Content | Topic from Search gaps, lost citations, community questions; full text as a child page; internal links from Site snapshot; OG image via Pillow now, `ImageProvider` later | `publish` bound to `pageId + revision`, status `draft`, `publish` or `future` | P1 owner's signed-in browser pastes from the page into any CMS. P2 `CmsPublisher` adapters; a standing grant for CMS **drafts** only (30-day expiry, daily cap) | `remoteId` = CMS post id; CMS URL stored (the product's own site); GSC impressions and clicks and GA4 sessions with `utm_campaign=<itemId>` at 7d/30d |
| **Coding** (metadata PRs) | `site_fixes`, from `fix` items with path `pr` | Minimal diffs (meta, canonical, JSON-LD, sitemap, llms.txt) made in the Hush computer; audit before and after in the PR body | `fixes` (the diff is the proposal); merge stays in GitHub | P2 GitHub App (Contents and Pull requests write, Metadata read; 1-hour tokens). The token is a `SecretRef`; the computer adapter writes a 0600 credential helper in a per-run temp dir, deletes it at run end, redacts it; never in a URL or `.git/config`. `git` added to the image | `remoteId` = PR number; `pullRequestState` polled; post-merge re-audit attached |
| **UGC video** (720p download only) | `ugc_video`, on demand | Brief → script → shot list → provider quote; crops, captions and end card with ffmpeg | `publish` kind `video` with `costCents` before approval | P1 script, captions SRT, title and end cards via Pillow. P3 `VideoRenderer` (Veo, Runway, Higgsfield) | MP4 variants on the owner's machine (Space attachments later); TikTok and Instagram handoff |
| **Influencer** (X creators only, 10% commission) | `influencer`, on demand | Discovery, scoring, deliverable check | `shortlist` (score, rate, reason, `budgetCents`), then `publish` per outreach email | P1 public-web discovery in the browser, the owner sends the draft; replies read via `mail_threads`. P3 `CreatorDirectory` (YouTube free, influencers.club), `AgentMailProvider.send`, DocuSeal, Agentcard with an owner-set cap. Lint refuses an outreach item without the owner's postal address and an opt-out line; opt-outs read from mail land in `## Do not contact` | Outreach `remoteId` = mail message id; deliverable URL verified like a post; payment recorded by the owner; no commission |

### 4.3 Ledger, cards, feed

**`MarketingItem`** (`packages/db/prisma/schema.prisma` plus the memory repo;
`packages/core/src/repos.ts` `MarketingItemRepo`; `packages/core/src/marketing-items.ts` state
machine with compare-and-set on `version`):

```
id, botId, kind: post|article|comment|fix|pr|video|outreach|reply
channel: x|linkedin|reddit|hacker_news|site|cms|repo|video|mail
status: proposed|waiting|authorized|scheduled|delivering|published|draft|failed|stale|expired|skipped|removed
pageId?, revision?, bodyHash, destinationId? (opaque connection id), blockId?, scheduledFor?
remoteId?, publishedAt?, verifiedAt?, checks: [{at, state}], metrics: [{at, source, values}]  (aggregates only)
estimateCents?, chargedCents?, critic?: "pass"|"flag", createdAt, updatedAt
```

No URL column: the client derives URLs from `(channel, remoteId)`; only CMS URLs (the product's
own site) are stored. `stale` when the source page revision moves; `expired` after 7 days
unanswered. `idempotencyKey = sha256(itemId)` so a retried job never double-posts.

**Cards** in `packages/contracts/src/marketing.ts`, inheriting validation, receipts, the tray
and the pane: `publish` (items with channel, title, body or `pageId + revision`,
`destinationId`, `scheduledFor`, `costCents`, `rule`, `path: api|browser|handoff`; actions
`authorize` and `revise`), `fixes` (url, kind, before, after, path; `apply` and `revise`),
`shortlist` (Phase 3). An `authorize` receipt is bound to `revision` or `bodyHash` and creates
the item as `authorized`: this is the execution lock `docs/cmo-product-map.md` says is missing.
`publish.deliver` refuses stale items.

**Draft lint before any card** (`packages/core/src/draft-lint.ts`, deterministic): length per
channel, link and hashtag counts, phrases from Voice `## Never say`, vendor self-mention,
numbers absent from the brief's facts, identical text across accounts. Phase 2 adds a
low-effort critic sub task (the Masters' Union tweets are the regression cases).

**Learning from edits.** `MarketingResponse.edits` already carries exact bodies for `drafts`;
a hook in `marketing-answer.ts` appends a diff summary to Voice `## Learned from your edits`;
every drafting playbook reads Voice first. The Feed shows the edit-free approval rate (approved
without edits ÷ approved, 30 days).

**What the owner sees.** (1) The composer bar (`MarketingTray`, three at most) shows waiting
items and cards with **Publish**, **Apply** or **Not now**. (2) A **Feed** view in
`apps/web/src/BotViewTabs.tsx` → `apps/web/src/CmoFeed.tsx`: a metric strip (sign-ups,
citations, clicks, replies against a 30-day baseline with its source, or "No source yet ·
Connect"), Waiting for you (grouped by channel), Shipped (receipt, liveness ticks, 24h/7d/30d
numbers, Retry, an "I posted it" URL field), and "12 of 40 daily runs used". (3) The `Measure`
run posts a five-line rundown and, weekly, a `results` card whose `nextExperiment` feeds the
next plan.

**Inbound loop.** `measure.item`, `hn.watch` and `reddit.watch` create `reply` items when a
shipped item gets a reply or comment; the next Social or Communities run drafts the answer.
New GSC queries become `article` proposals.

### 4.4 Integrations

**Rules.** An official API adapter whenever one is self-serve. The owner's signed-in browser
only for the owner's own property with no API (any CMS), Reddit reads and opt-in single posts,
and AI-visibility spot checks. Handoff for Reddit by default, HN, TikTok and Instagram, and any
channel whose connection is missing or expired (the item degrades to handoff instead of
failing silently). Never: LinkedIn or X writes by browser, bulk anything, consumer AI-site
scraping, automated account creation.

**Connections hub** (Phase 2). `packages/contracts/src/connections.ts`: `Connection { id,
userId, botId, provider, kind: oauth|token|app_install, status: pending|connected|expired|
revoked, scopes[], expiresAt?, createdAt, lastVerifiedAt, revokedAt }`; no handle, email or
label column; the provider's account label is fetched only by an explicit "Check" action or
the daily `verify`, never on render. `packages/core/src/secret-vault.ts`: `SecretVault
{ put(blob) → SecretRef; get(ref); delete(ref) }`; core passes `SecretRef`s only.
`packages/adapters/src/envelope-vault.ts`: AES-256-GCM with `HUSH_VAULT_KEY` (≥32 bytes,
checked in `apps/api/src/runtime.ts`), a random 96-bit nonce per record, AAD = `Secret.id`, a
`keyId` column and a documented rotation procedure. `packages/core/src/connections.ts`:
`begin` (HMAC state over `userId:botId:provider:nonce`), `complete`, `verify` (one read call
daily), `revoke`; best-effort revocation at the provider on bot and account deletion.
`apps/api/src/connections-router.ts` with `GET /connections/callback/:provider` that accepts a
single-use OAuth `code` with PKCE and state and **never credentials in the query**; the
desktop opens the authorize URL in the system browser through the existing external-open path.
WordPress Application Passwords hand the password back in the `success_url`, which must be
`https://` or a custom scheme: the desktop registers `hush://connections/wordpress` (a
`url-policy.ts` change with its own test) and posts the blob to the API in a request body; the
web fallback is a manual paste with no `success_url`; GCLB request logging stays off.
`apps/web/src/ConnectionsView.tsx` with two groups: Connected (verified <time>, Revoke) and
Open in browser (the existing catalog). The vault key, every vendor key and every
self-host client credential (X, LinkedIn, GitHub App id, private key and webhook secret,
WordPress.com) join `secrets[]` in `agent-resources.ts` so `redact.ts` scrubs them.

This is a new class of stored secret. AGENTS.md invariant 2 ("credentials stored only as
hashes") is a listed non-negotiable; amending it for encrypted third-party tokens is an owner
decision (§6), made before the first adapter merges.

**Interfaces** (`packages/core/src/integrations/*.ts`; adapters in
`packages/adapters/src/<provider>-<interface>.ts` with `fake-*.ts` and a
`<interface>-conformance.test.ts` over a stubbed `fetch`, no network):

```ts
export interface SocialPublisher {
  readonly provider: "x" | "linkedin" | "fake";
  estimateCents(input: { text: string; parts?: string[] }): number;
  publish(input: { connection: SecretRef; text: string; parts?: string[]; media?: MediaRef[]; idempotencyKey: string }): Promise<{ remoteId: string; at: Date }>;
  verify(input: { connection: SecretRef; remoteId: string }): Promise<"live" | "removed" | "unknown">;
  metrics?(input: { connection: SecretRef; remoteId: string }): Promise<{ impressions?: number; engagements?: number } | null>;
}
export interface CmsPublisher {
  readonly provider: "wordpress" | "wordpress_com" | "webflow" | "ghost" | "framer" | "shopify" | "notion" | "wix" | "sanity" | "repo" | "fake";
  destinations(connection: SecretRef): Promise<{ id: string; name: string; fields: { id: string; type: string }[] }[]>;
  publish(input: { connection: SecretRef; article: Article; mapping: FieldMapping; status: "draft" | "publish" | { at: Date }; idempotencyKey: string }): Promise<{ remoteId: string; url: string | null; status: string }>;
  update(input: { connection: SecretRef; remoteId: string; article: Article; mapping: FieldMapping }): Promise<{ url: string | null }>;
  updateMeta?(input: { connection: SecretRef; remoteId: string; meta: PageMeta }): Promise<void>;
  verify(input: { url: string }): Promise<{ state: "live" | "missing" | "unknown"; title?: string }>;
}
export interface RepoProvider {
  readonly provider: "github_app" | "fake";
  installUrl(state: string): string;
  listRepos(connection: SecretRef): Promise<{ id: string; fullName: string; defaultBranch: string }[]>;
  cloneCredential(connection: SecretRef, repoId: string): Promise<{ credential: SecretRef; expiresAt: Date }>;
  openPullRequest(input: { connection: SecretRef; repoId: string; head: string; base: string; title: string; body: string; idempotencyKey: string }): Promise<{ number: number; headSha: string }>;
  pullRequestState(connection: SecretRef, repoId: string, number: number): Promise<"open" | "merged" | "closed">;
}
export interface SiteAnalytics {   // GSC + GA4, aggregates only, never event-level rows
  sites(connection: SecretRef): Promise<{ id: string }[]>;
  pages(input: { connection: SecretRef; site: string; range: DateRange; filter?: { page?: string; utmCampaign?: string } }): Promise<Row[]>;
  queries(input: { connection: SecretRef; site: string; range: DateRange; limit: number }): Promise<Row[]>;
  inspect?(input: { connection: SecretRef; site: string; url: string }): Promise<{ indexed: boolean; lastCrawl?: Date }>;
}
export interface SiteAudit { audit(input: { url: string; strategy: "mobile" | "desktop" }): Promise<{ lcpMs?: number; cls?: number; inp?: number; scores: Record<string, number>; issues: AuditIssue[]; at: Date }>; }
export interface KeywordData { volumes(input: { connection: SecretRef; keywords: string[]; locale: string }): Promise<{ keyword: string; volume: number; cpc?: number }[]>; estimateCents(input: { keywords: number }): number; }
export interface AnswerEngine {
  readonly engine: "chatgpt" | "claude" | "gemini" | "perplexity" | "google_ai_overview" | "fake";
  answer(input: { connection: SecretRef | null; prompt: string; locale?: string }): Promise<{ text: string; citations: { url: string; title?: string }[]; at: Date }>;
  estimateCents(): number;
}
export interface VideoRenderer {
  readonly provider: "veo" | "runway" | "higgsfield" | "fake";
  estimateCents(spec: VideoSpec): number;
  render(input: { connection: SecretRef | null; spec: VideoSpec; idempotencyKey: string }): Promise<{ jobId: string }>;
  status(input: { connection: SecretRef | null; jobId: string }): Promise<{ state: "queued" | "running" | "done" | "failed"; assetRef?: string; chargedCents?: number }>;
}
export interface CreatorDirectory {
  readonly provider: "youtube" | "influencers_club" | "modash" | "fake";
  search(input: { connection: SecretRef | null; platform: string; topics: string[]; minFollowers?: number; limit: number }): Promise<{ creatorRef: string; platform: string; followers: number }[]>;   // no contact data
  profile?(input: { connection: SecretRef | null; creatorRef: string }): Promise<CreatorProfile>;   // contact fields → Creators page only
}
// AgentMailProvider gains: send(scope, { to, subject, text, inReplyTo?, idempotencyKey }) → { messageId }
export interface JobQueue { enqueue(name: JobName, payload: { itemId?: string; botId: string }, runAt?: Date): Promise<void>; }
```

**Jobs.** A registry in `packages/core/src/jobs.ts`; `apps/worker/src/tasks.ts` registers
`site.crawl`, `site.audit`, `analytics.pull`, `cwv.pull`, `geo.sweep`, `hn.watch`,
`reddit.watch`, `publish.deliver`, `measure.item`, `video.render`. The API runs the same
registry on an in-process timer queue unless `HUSH_WORKER=external`, so the first run needs
nothing else; `scheduledFor` items survive restarts only with Postgres. Payloads carry opaque
ids; job logs are bare words. Every fetch of an owner-supplied URL (`site.crawl`, `site.audit`,
`CmsPublisher.verify`, the "I posted it" field) goes through the SSRF guard already in
`apps/egress/src/policy.ts` and `resolve.ts` on `dev` (private, CGNAT, link-local and metadata
ranges refused; resolve once and pin; re-check on every redirect; http(s) only on 80/443;
redirect and size caps), with a test.

**Owner setup (exact).**

| Connection | Owner does | Vault blob (core row holds ids and status only) |
|---|---|---|
| Google (GSC + GA4) | Connections → Google → Connect (`webmasters.readonly`, `analytics.readonly`) → pick site and property | refresh token; site and property ids. Hosted: OAuth verification (homepage, privacy policy, demo video) above 100 users; self-host: publish the consent screen to Production or refresh tokens die in 7 days; `HUSH_GOOGLE_CLIENT_ID/SECRET` |
| X | Connect → authorize on x.com; the card shows "$0.02 per post, $0.20 with a link" once | access and refresh token, user id; self-host `HUSH_X_CLIENT_ID/SECRET` |
| LinkedIn | Connect → authorize (`openid profile w_member_social`); reconnect every 60 days; Pages after Community Management approval and an admin page role | token and author URN; self-host `HUSH_LINKEDIN_CLIENT_ID/SECRET` with an HTTPS callback |
| GitHub | Install the Hush GitHub App on selected repos → pick the repo | installation id, repo id; self-host app id, private key, webhook secret |
| WordPress (self-hosted) | Enter the site URL → approve the application password (HTTPS site; Author or Editor user); the desktop receives it over `hush://`, the web pastes it | user_login and application password |
| WordPress.com / Jetpack | OAuth2 (`posts media`); re-authorize on 401 | token and site id; self-host client id and secret |
| Webflow | Paste a site token with `cms:write` or OAuth → pick the collection → map title, slug, body, summary, image | token, collection and mapping |
| Ghost, Shopify, Notion, Framer, Wix, Sanity | Paste the key the provider's settings page issues → pick the blog, collection, database or dataset | token and target ids |
| PageSpeed Insights | Nothing (an optional key raises quota) | optional key |
| AI-visibility engines, DataForSEO, video, creators | Hosted: nothing; self-host or BYO: paste a key; set a monthly cap per bot | key |
| Reddit, Hacker News, TikTok, Instagram | Nothing to connect. Reddit opt-in posting: sign in once on the Hush computer, tick "Post from my Reddit" on a card | nothing |

### 4.5 Efficiency

1. The model only for judgment: crawl, audit, analytics, visibility sweeps, delivery,
   liveness and metrics are jobs with zero tokens. Budget at the full channel set with
   `SCHEDULE_EFFORT_STEPS` 12/40/80: Measure 12 + Search 40 + Communities 40 + Social 12 =
   **≤104 steps on ordinary days, ≤184 on content days** (Content at high), six runs at most.
2. A 1,500-character injected digest instead of a 20,000-character `page_read`; channel pages
   keep `## Changed since last run` at the top.
3. "Nothing changed, stop": every slot instruction begins "Read `## Changed since last run`;
   if empty and no reply items, end" (2–3 steps). Phase 2 adds a `skipped` outcome set by the
   worker so the run never starts.
4. One cached crawl per owner, delta by `lastmod` and ETag, full weekly.
5. AI visibility by cost tier: 15 core prompts daily and the full set weekly; samples and
   engines are owner-set with the estimate shown (§3 for the arithmetic).
6. One computer per owner, booted once by the staggered batch; API publishing runs with the
   computer off; the 30-minute idle stop unchanged; per-owner minute offsets keep one time
   zone from colliding (E2B Hobby allows 20 concurrent sandboxes; Pro is $150/month).
7. Caps against slop: ≤3 proposed items per channel per day, ≤10 waiting; a run must retire
   an item before adding one.
8. Optional `model` on each slot (from `HUSH_MODELS`) so Social runs on the cheapest model and
   Content on the strongest. `Run` gains `steps`, `toolCalls`, `tokens` and `computeSeconds`
   (additive) **in Sprint 3**, so pricing is decided on measured numbers; the Feed prints
   "12 of 40 daily runs used". No credits; nothing pauses silently.
9. Cost at parity volume: §3's table. Tokens and compute are the same order as all
   third-party fees combined; AI-visibility sweeps dominate when switched on.

### 4.6 Ten things that make it better than Okara, each testable

1. **Receipts with liveness.** Every authorized item ends `published`, `draft`, `failed` or
   `removed` with an opaque remote id and 24h/7d/30d checks. Test: a 30-day ledger with zero
   items in `authorized` or `delivering` older than a day.
2. **A number per item.** Any shipped item shows impressions, clicks, sessions
   (`utm_campaign=<itemId>`), replies or citations against a baseline. Test: ≥90% of published
   items have a metric snapshot at 7d when the matching connection exists; LinkedIn counts as
   owner-supplied until `r_member_social`.
3. **A closed citation loop.** A lost citation yields a fix or article item within 24h. Test:
   inject a lost citation in the fake engine; an item appears on the next Search run.
4. **Learns from edits, visibly.** Voice grows from receipts; the edit-free approval rate is
   on the Feed; lint blocks vendor self-mention. Test (deterministic): a drafts response with
   edits appends to Voice; lint rejects a vendor mention. KPI: ≥70% edit-free over 30 days.
5. **Community safety by design.** Offline tests for caps, cooldowns, the age and karma gate
   and the rule on the card; a manual pilot log on a disclosed account.
6. **Inbound signal.** Replies on X, Show HN comments, Reddit replies and new GSC queries
   become items. Test: comment on a test item; a reply draft appears within one run.
7. **Verified connections, not browser sign-ins.** Test: revoke a token at the provider; the
   hub shows `expired` within one daily verify and the next proposal is a handoff.
8. **AI visibility with variance.** Test: the AI visibility page shows N prompts × M engines
   × 3 samples with ± on a fake-engine fixture.
9. **Code measures, model decides.** KPI, visible per bot: ≤104 steps and ≤6 model runs on an
   ordinary day at the full channel set.
10. **Auditable privacy and an open surface.** No handle, email or URL-with-handle column;
    tokens are ciphertext in one table; a page lists every outbound host per adapter; Phase 3
    MCP server (`apps/mcp`) exposes `feed.list`, `item.authorize`, `item.publish`,
    `results.get` with webhooks. Test: an egress capture of the API and worker over one day
    shows only listed hosts and the owner's own site; an item is authorized and published end
    to end from an MCP client.

Commercial bars (flat price, no credits, N products per plan, cancel in-app, no demo-call
refund policy) are already Hush's shape in `packages/contracts/src/plans.ts` and need the
pricing decision in §6, not code.

### 4.7 What stays out of scope, and why

WhatsApp and Telegram chat and a daily digest email need a phone or email column, which the
privacy invariants forbid; desktop notifications cover the same need. Team members acting on
Feed items is a Teams decision (§6). Localization of generated content is a per-bot
`## Instructions` matter, not a product feature. Backlink data has no free source; the SEO row
says so rather than inventing a score. Okara v2's landing pages, product content and cover
images are article kinds for a later phase.

### 4.8 Phases

**Phase 0 (this week, no code).** Apply for the slow approvals: X developer account
(pay-per-use), LinkedIn Community Management (Development tier: legal entity, business email,
address, privacy policy, Page super-admin verification), Google OAuth verification (two
read-only scopes; homepage, privacy policy, demo video), Reddit Data API, GitHub App
registration. Write the hosted-paid direction into `VISION.md` and `docs/cmo-product-map.md`;
every vendor stays optional so self-host keeps working. Decide BYO-by-default for metered
vendors and per-bot caps. Approve the `skillIds` contract change, the card shapes and the
vault amendment.

**Sprint 0 (about one week).** §4.0.

**Phase 1 (about five weeks, no new vendor, no new env var).**
- Sprint 1, contracts and skills: `bot-templates.ts` (`skillIds`, `pages`),
  `packages/core/src/bot-templates.ts`, repos and additive SQL; ten skills in
  `skills-catalog.ts`; slot entities; plan-confirm enables slots in `marketing-answer.ts`
  (plus `timeZone`); `MARKETING_CHANNELS_MAX` 8 for plan cards; `schedules.runNow` in
  `apps/api/src/router.ts` with a Run button in `ScheduleView.tsx`; starter chips "Review
  today's queue" and "What shipped"; `computer-apps.ts` gains `ghost`, `substack`, `medium`,
  `threads`, `hackernews`.
- Sprint 2, cards and ledger: `publish` and `fixes` in `marketing.ts` with
  `validateMarketingAnswer` branches and tests; `MarketingItem` model, repos,
  `marketing-items.ts` (stale detection hooked into the Spaces save path); `draft-lint.ts`
  inside `marketing-tool.ts`; the Voice edit hook; Publish and Apply bars in
  `MarketingReview.tsx`; `CmoFeed.tsx` and a `feed` view; derived URLs and "I posted it"
  parsing.
- Sprint 3, jobs without vendors: `jobs.ts` and the in-process queue; the worker registry;
  `site.crawl`, `site.audit`, `hn.watch`, `reddit.watch`, `measure.item` liveness behind the
  SSRF guard; the digest in `instructions.ts`; `## Changed since last run`; per-slot `model`;
  run metering columns; Reddit reads and opt-in single posts through the owner's Mac with the
  rule on the card and the Mac-offline rule; HN, X and LinkedIn handoff items. Image v0.0.6
  adds `git`, `ffmpeg`, `jq` and `python3-bs4` to `infra/computer/Dockerfile`, republished with
  `pnpm computer:publish` and the pinned digest updated.
- Exit test (offline, scripted runtime and fake jobs): a fresh CMO on a cold public site
  completes research, confirms a plan with four channels spanning all four slots, has five
  schedules running, shows a Feed whose waiting items carry receipts after handoff, and posts
  a daily rundown.

**Phase 2 (weeks 7–13): Connections hub and the first adapters.** `SecretVault` and the
envelope adapter with `Secret` and `Connection` tables; `connections-router.ts` OAuth start and
callback for Google, X, LinkedIn, GitHub App and WordPress.com; the `hush://` WordPress flow;
token-paste flows for WordPress, Webflow, Ghost, Shopify, Notion, Framer, Wix, Sanity;
`ConnectionsView.tsx`. Adapters with fakes and conformance suites: `google-site-analytics`,
`x-social`, `linkedin-social`, `wordpress-cms` (with the companion plugin for SEO fields),
`wordpress-com-cms`, `webflow-cms`, `ghost-cms`, `github-repo`, `psi-site-audit`, `agent-mail`
`send`. Jobs `publish.deliver` (idempotent, stale refusal, `publishAt`), `analytics.pull`,
`cwv.pull`. A standing grant for CMS drafts and PRs (`StandingGrant { scope, cap, expiresAt }`,
created only from a publish-card option, 30-day expiry). Unattended `delegate` for scheduled
runs with split budgets. The critic sub task.

**Phase 3 (weeks 14–19): measurement, media, creators, open surface.** `AnswerEngine` adapters
(Gemini, Anthropic, OpenAI, Perplexity Agent API, DataForSEO or SerpApi) and `geo.sweep` with
owner-set samples; `KeywordData` DataForSEO (BYO); the remaining CMS adapters; `VideoRenderer`
(Veo, Runway, Higgsfield) with a per-clip quote and Space attachments; `CreatorDirectory`, the
`shortlist` card, per-bot mailbox outreach with the CAN-SPAM lint, DocuSeal, the Agentcard
payment handoff; public autopilot per destination with daily caps (≤1 article/day, ≤1
post/channel/day), owner-granted, 30-day expiring; LinkedIn Pages and the Reddit API when
granted; `apps/mcp` and webhooks; the outbound-host list page.

**Phase 4 (later).** Stripe Connect payouts, link building, TikTok and Instagram publishing
after app audit, confidential inference for CMO runs.

## 5. Risks

| Risk | Mitigation |
|---|---|
| LinkedIn UA 8.2, X Automation Rules, Reddit's bar on agentic accounts (unverified), OpenAI and Google scraping terms | APIs with a per-item consent card for X and LinkedIn; browser only for Reddit reads and owner-triggered single posts from the owner's own session and IP; visibility sweeps via APIs; HN never automated |
| Spam and account bans (every Okara review warns of it) | Caps, cooldowns, account-age and karma checks, the rule on the card, a disclosure line, lint, no bulk, the owner's IP, a removal log on the Feed; opt-in posting pauses after one removal |
| Slop and self-promotion (the Masters' Union tweets) | Deterministic lint before any card; Voice from the owner's edits; a critic pass in Phase 2; the edit-free rate visible |
| Vendor churn (Sora gone; Perplexity Sonar chat retiring per third parties; Framer API in beta) | Provider-neutral interfaces, fakes, conformance suites; price shown per item; no vendor in core |
| Vendor approvals take months (LinkedIn Pages, Reddit API, Google verification) | Apply in Phase 0; everything degrades to handoff with receipts; a feature flag per connection kind; read-only Google scopes keep the unverified-app warning tolerable in pilot |
| Token custody and expiry | Vault only in adapters; keys in `secrets[]` for redaction; revoke at the provider on disconnect and deletion; LinkedIn 60-day and X 2-hour tokens handled with `expiresAt`, nudges and locked refresh; LinkedIn's 48-hour retention honoured by storing counts only |
| Credentials in transit (WordPress `success_url`) | `hush://` custom scheme on the desktop, manual paste on the web, never a credential in a callback query, request logging off at the edge |
| SSRF from owner-supplied URLs | The egress policy and pinned resolver reused in jobs, with tests |
| Cost blow-ups (visibility sweeps, video, X links, tokens, compute) | An estimate on every proposal, per-bot monthly caps, BYO keys by default, `chargedCents` on the Feed, metering from Sprint 3, owner-set samples and engines |
| First-run path (worker needs Postgres; `pnpm dev` runs api and web only) | The in-process queue unless `HUSH_WORKER=external`; every provider null by default; conformance tests offline |
| Shared browser sessions across an owner's bots | Documented in the hub; connections are per bot; handoff kinds never touch another product's session |
| Commercial email law | Sender address and opt-out required by lint; opt-outs honoured from the mailbox |
| Page caps (200 per space, 100,000 chars) | Articles archived monthly; the ledger lives in its table, not in pages |
| Hosted-paid vs self-host governance mismatch | The Phase 0 doc update before any Hush-paid key is wired |
| Hallucinated "published" claims | Items reach `published` only from a provider receipt, a fetched URL or a shared screenshot; playbooks say "claim saved or sent only after tool confirmation" |

## 6. Decisions needed from the owner

1. **Pricing.** Full use costs roughly $40–100 in third-party fees plus $30–45 in tokens and
   $10–25 in compute per owner-month without visibility sweeps, and $250–300 more with 100
   prompts on five engines at three samples; Hush plans are $19/$49/$149 by bot count with
   no credits. Options: CMO included in Classified and above with visibility at 15 prompts
   and 100 on Top Secret; a flat CMO add-on; BYO keys for metered vendors. Keep flat, no
   credits, cancel in-app, and decide on a free tier that finishes.
2. **Hosted OAuth apps and vault-key custody** are hosted-product commitments; `VISION.md`
   still says self-host first.
3. **AGENTS.md invariant 2.** Encrypted third-party tokens are a new class of stored secret;
   approve the amendment (ciphertext in one table, keys only in adapters, revocable) before
   the first adapter merges.
4. **Approve the `skillIds` contract change and the `publish`, `fixes` and `shortlist` card
   shapes** before Sprint 1.
5. **Reddit opt-in posting from the owner's session:** ship with the ToS caveat after reading
   the live User Agreement, or keep handoff only.
6. **Teams:** whether teammates may authorize Feed items.

## 7. Sources

Okara: https://okara.ai/ · /pricing · /about · /customers · /agency · /refund-policy · /skills ·
/agent/{reddit,seo,geo,twitter,writer,linkedin,ugc-video,coding,influencer} ·
/docs/llms.txt · /docs/{introduction,quickstart,plans,credits,faq}.md ·
/docs/dashboard/{overview,terminal,company,agents-feed,talk-to-ai-cmo}.md ·
/docs/dashboard/analytics/{overview,seo,links,geo,technical,traffic}.md ·
/docs/channels/{overview,seo,reddit,twitter-x,linkedin,articles,hacker-news,influencer}.md ·
/docs/integrations/{overview,wordpress,webflow,framer,twitter-oauth,linkedin-oauth,github,google-analytics,google-search-console,whatsapp,telegram}.md ·
/docs/features/{multi-project,team-sharing,website-refresh,seo-fixes,localization}.md ·
/docs/guides/cmo-setup-guide.md · /blog/{introducing-okara-ai-cmo,okara-ai-cmo-pricing-analysis,vibiz-alternatives,reddit-marketing-strategy} ·
/customers/{lovie,qlero}. Not fetchable: /agent/hackernews (404), finder.techleap.nl (403),
thatmarketingbuddy.com (partial).

Coverage and reviews: vercel.com/blog (case study), peakxv.com, storyboard18.com,
the-ai-marketing-newsletter.beehiiv.com, iphonesoft.fr, martechedge.com, einpresswire.com,
digit.in, unionpress.beehiiv.com, efficienist.com, incrypted.com, tribechat.com, trustpilot.com,
hypertools.so, makerstack.co, belreos.com, aisofting.com, ranked.ai, hunted.space (Product Hunt
mirror), hn.algolia.com.

Platform and vendor pages: docs.x.com (pricing, developer policy, OAuth 2.0, web intent),
learn.microsoft.com/linkedin (share-on-linkedin, posts API, community-management app review,
restricted use cases, token lifetimes), linkedin.com/legal/user-agreement,
github.com/HackerNews/API, news.ycombinator.com/newsguidelines.html, developers.google.com
(search console, analytics data API, PageSpeed, OAuth2, YouTube quota), support.google.com/cloud
(verification), ai.google.dev/gemini-api/docs/pricing, platform.claude.com (web search tool),
developers.openai.com (pricing, video generation), docs.perplexity.ai (pricing), serpapi.com
(pricing, AI overview), dataforseo.com (pricing), make.wordpress.org (application passwords
integration guide), developer.wordpress.com (OAuth2), developers.webflow.com, docs.ghost.org,
framer.com/updates/server-api, shopify.dev, developers.notion.com, dev.wix.com, sanity.io/docs,
docs.github.com (apps, permissions, rate limits, PATs), docs.dev.runwayml.com (pricing),
higgsfield.ai/blog/higgsfield-api, lumalabs.ai/api/pricing, modash.io/api, influencers.club/api,
docs.agentmail.to, docuseal.com/pricing, docs.stripe.com/connect/pricing, e2b.dev/pricing,
ftc.gov (CAN-SPAM guide), redditapis.com (subreddit AI rule index), r.datuan.dev (r/redditdev
mirror; unverified), vercel.com/ai-gateway/models/mimo-v2.6-pro.
