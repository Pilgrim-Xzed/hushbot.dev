# Connections

A connection is the owner's own account or property, connected once through the provider's
official API instead of a browser sign-in on the bot's computer. A CMO bot publishes through
it with a provider receipt, measures results from the owner's own Google data, and, where
the owner grants it, files CMS drafts on a schedule or, under the owner's
[autopilot](#autopilot), posts to X and publishes articles on its own. Connections live in
**Settings → Connections** and a contextual sidebar opened by a CMO chat or Feed item.
A provider-specific request opens that provider directly and returns to the originating
work. Connections are per bot: connecting X for one bot connects it for that bot only.
Browser sign-ins use the separate [private computer handoff](bot-templates.md#contextual-app-access);
they never create an API connection or a publishing grant.

This runbook covers the operator (self-host client credentials, the vault key, callback
URLs) and the owner (what to click per provider, what each connection costs and when it
expires), then what Hush stores and how to rotate the key. The design and the vendor
research are in [docs/research/okara-study.md](research/okara-study.md) §3 and §4.4.

## What Hush stores

| Stored | Never stored |
| --- | --- |
| Provider, kind (`oauth`, `token`, `app_install`), status (`pending`, `connected`, `expired`, `revoked`), granted scopes, timestamps | A handle, an email, an account label, a profile |
| The provider's own name for a destination: a collection, blog, repository, site or property (the owner's property, not a person) | Request bodies, provider error text |
| Tokens, keys and application passwords as AES-256-GCM ciphertext in the `Secret` table, under `HUSH_VAULT_KEY`, one record per connection (plus a short-lived one for the PKCE verifier while a browser flow is pending) | The same in plaintext anywhere: not in core, not in logs, not on the wire |

The provider's label for the account ("@handle", the Google account) is fetched by an
explicit **Check**, shown once and discarded. Logs carry opaque ids; every error message is
fixed text (`Connection failed`, `Provider not available`, `Reconnect needed`), never the
provider's words. Core passes only an opaque `SecretRef`; the adapter that talks to the
provider reads the token itself. **Revoke** asks the provider to revoke (best effort, where
the provider has a revoke call), then deletes the secret. Core revokes every connection of a
bot or an account the same way when either is deleted; neither deletion is offered in the
product yet. This is the one amendment to AGENTS.md invariant 2.

## Operator setup

Nothing here is needed to run Hush: with no provider configured, Connections lists nothing
to connect and every publish item stays a handoff. Each variable below is read only in the
shared API/worker connection composition, and is never logged. The API also includes
these secrets in its model-error redaction list.

1. **Vault key.** `HUSH_VAULT_KEY` is 32 random bytes, hex or base64:
   `openssl rand -hex 32`. It is required as soon as any provider is configured; the API
   refuses to start without it and names the variable. Keep it where you keep
   `DATABASE_URL`: losing it loses every connection (owners reconnect; nothing else is
   lost). Use `HUSH_REPOS=prisma`: with the memory repositories, connections vanish on
   restart. Leave `HUSH_WORKER` empty to run jobs in the API. For
   `HUSH_WORKER=external`, run `apps/worker` against the same `DATABASE_URL`, and supply
   the same vault key, optional previous key, public API URL and provider credentials
   to both processes. The worker reads its process environment; starting it does not
   import the API bootstrap or load the API's `.env` file. Supply `HUSH_PSI_API_KEY`
   there too if you use it. Both processes use the same provider registry and
   PostgreSQL-backed locks; workers serialize each bot's ledger jobs before checking
   delivery and measurement state. A missing hub sends nothing; a missing provider or
   unreadable credential cannot fall back to an unchecked send. These paths have offline
   regression coverage; configuring them still requires an operator deployment.
2. **Public URL.** `HUSH_PUBLIC_URL` is the API's public `https` origin (`http` only on
   loopback), the one providers send the owner back to. Every browser-flow provider's callback is
   `<HUSH_PUBLIC_URL>/connections/callback/<provider>`; register it exactly, with no
   trailing slash. LinkedIn accepts only `https` redirects, so real providers need a public
   deployment or a tunnel; local work uses the fake provider, which needs no public URL.
3. **Client credentials.** A provider appears in Connections only when its pair is set
   (`system.status.connections.providers` lists what the server can connect):

   | Provider | Variables | Register this callback |
   | --- | --- | --- |
   | Google | `HUSH_GOOGLE_CLIENT_ID`, `HUSH_GOOGLE_CLIENT_SECRET` | `…/connections/callback/google` |
   | X | `HUSH_X_CLIENT_ID`, `HUSH_X_CLIENT_SECRET` | `…/connections/callback/x` |
   | LinkedIn | `HUSH_LINKEDIN_CLIENT_ID`, `HUSH_LINKEDIN_CLIENT_SECRET` | `…/connections/callback/linkedin` |
   | GitHub | `HUSH_GITHUB_APP_ID`, `HUSH_GITHUB_APP_SLUG`, `HUSH_GITHUB_PRIVATE_KEY`, `HUSH_GITHUB_WEBHOOK_SECRET`, `HUSH_GITHUB_CLIENT_ID`, `HUSH_GITHUB_CLIENT_SECRET` | Callback URL `…/connections/callback/github` |
   | WordPress.com | `HUSH_WORDPRESS_COM_CLIENT_ID`, `HUSH_WORDPRESS_COM_CLIENT_SECRET` | `…/connections/callback/wordpress_com` |
   | WordPress, Webflow, Ghost | none: the owner pastes a key the site issued | none |
   | Fake (development) | `HUSH_CONNECTIONS_FAKE=1`, never in production | none |

4. **Edge logging.** Keep request logging off at any proxy or load balancer in front of
   `/connections`. The callback query carries only a single-use code and a signed state,
   and the WordPress application password travels only in a POST body, but a logged query
   string is still one line too many. The GCP pilot's balancer already logs nothing.

`/connections` is a plain HTTP route on the API, not part of the RPC. The API keeps it for
itself even when it serves the web app (`HUSH_WEB_DIST`); a separate web origin or a
development proxy must forward `/connections/*` to the API as it forwards `/rpc`.

## Providers

Every browser flow is the same for the owner: **Connect** opens the provider's authorize
page in the system browser (desktop) or a new tab (web); approving lands on a page that says
"Connected. Return to Hush."; the connection then shows as Connected with its destinations.
The state Hush signs into that round trip is bound to one owner, bot and provider and
expires after ten minutes; a replayed or stale callback is refused with fixed text. Every
token flow is a paste form with exactly the fields the provider needs, verified with one
read call before anything is stored.

### Google (Search Console and GA4)

Read-only; feeds the Results page, never posts anything.

- **Operator.** In a Google Cloud project enable the Google Search Console API, the Google
  Analytics Data API and the Google Analytics Admin API (the property list comes from it).
  Create an OAuth client of type Web application with the
  callback above. On the consent screen request
  `https://www.googleapis.com/auth/webmasters.readonly` and
  `https://www.googleapis.com/auth/analytics.readonly`, then **publish it to Production**:
  an app left in Testing issues refresh tokens that die after seven days, and owners would
  reconnect weekly. Unverified production apps serve up to 100 users with a warning screen;
  verification (homepage, privacy policy, demo video) lifts that.
- **Owner.** Connections → Google → Connect → approve the two read-only scopes. The
  destinations are every verified Search Console site (`sc-domain:` and URL-prefix
  properties) and every GA4 property the account can read; all of them feed Results, so
  connect an account that sees only this product's properties.
- **What it does.** `analytics.pull` fetches Search Console queries and pages and GA4
  sessions for the last 7 and 30 days, aggregates only, and writes the Results page's
  `## Search` and `## Traffic` sections. A week and a month after an item went out it gets
  its own numbers by its page URL and by rows tagged `utm_campaign=<item id>`; Hush does not
  add that tag to links yet, so the page URL is what counts for now. Event-level rows are
  never fetched or stored.
- **Expiry.** The refresh token lasts until the owner revokes it in their Google account
  or the operator's app leaves Production. A dead refresh token marks the connection
  `expired`; reconnect from Connections.

### X

- **Operator.** An X developer account with a project and app, OAuth 2.0 user
  authentication enabled, permissions Read and write, the callback above. The X API is
  pay-per-use and billed to the developer account that owns the app; Hush's adapter
  estimates 1.5¢ per post and 20¢ per post that carries a link (X's published pricing,
  2026-10). Autopilot counts the same prices in millicents (1,500 a post, 20,000 with a
  link) and 500 for each read of an autopilot post's numbers or status: that read price is
  an assumption, so check it and the rest against X's current price list before enabling
  X, and before offering autopilot on it.
- **Owner.** Connect → authorize on x.com with `tweet.read tweet.write users.read
  offline.access`. The destination is the account itself. X's policy requires express
  consent before anything is posted for someone. That is the owner's tap (Authorize on a
  publish card, or Post in the Feed), or their [autopilot](#autopilot) Allow: a 30-day
  mandate recorded with the version of the consent text the owner read, under which every
  post first waits in Going out where the owner can stop it. Card grants never cover social
  posts. Whether a mandate is the consent X's terms ask for is an open question for the
  operator (or their counsel) to settle before anyone allows autopilot on a real X
  account; until then autopilot is built and tested against the fake X only.
- **Expiry.** Access tokens last two hours and refresh on their own; a revoked refresh
  token marks the connection `expired`.
- **Threads.** A body longer than one post goes out as a thread, cut by `splitXThread`
  (the same cut the owner's preview shows): at paragraph breaks, each post at most 280 by
  X's weighting, each replying to the one before. Lint holds the bot's copy to six posts,
  and `items.edit` holds the owner's Feed edit to the same. Each post is billed, so the Feed
  shows the thread's fee. If a later post fails after the first is out, the item is
  published with the first post's id and a Provider refused failure, and the Feed reads
  "Posted · thread incomplete" (with the ids of the replies that did go out, so Take down
  still reaches every one); it is never re-posted, and a retried delivery reports the same
  incomplete thread without posting again.
- **Receipts.** A published item carries the post id (a thread's first post) and
  `https://x.com/i/status/<id>`; a thread sent since autopilot also keeps its replies' ids
  (`remoteParts`). The Feed's liveness check fetches that URL like any other link. A post
  that went out under autopilot is read through the connection instead: its impressions
  and engagements, and, when X returns none, whether it still stands. Such a read is
  charged against the fee limit on a 2xx or 404 answer; one that fails records `unknown`,
  costs nothing and never pauses anything. Other X items are not read for numbers.
- **Take down.** The Feed's **Take down** deletes a post through the API: a thread's
  replies from the last, then its first post. It is offered only where every post id is
  known (a single post, or a thread with its `remoteParts`). A post already gone counts as
  deleted. A refused token answers `TAKE_DOWN_FAILED` with reason `auth` (and the
  connection reads expired); anything else, a rate limit included, reason `provider`. The
  item reads `removed` with `takenDownAt`, and an owner's take down never pauses autopilot.

### LinkedIn

- **API version.** Requests use `LinkedIn-Version: 202609`; the sunset `202509` version
  is no longer sent.
- **Operator.** A LinkedIn app (it needs a LinkedIn Page as its company) with the
  products Share on LinkedIn and Sign In with LinkedIn using OpenID Connect, and the
  callback above under Authorized redirect URLs; LinkedIn accepts only `https`. Company
  Pages need the Community Management API, a separate review that takes weeks; Hush posts
  to the member's own profile.
- **Owner.** Connect → authorize `openid profile w_member_social`. The destination is the
  owner's profile.
- **Expiry.** Tokens last **60 days and cannot be refreshed**; `expiresAt` shows on the
  connection, and the owner reconnects from Connections. A reconnect is a new connection:
  items that failed with Reconnect needed against the old one are authorized again from a
  fresh card, not retried. A Feed proposal still waiting for **Post** goes to the new
  connection when it is the only one that carries LinkedIn.
- **Receipts.** The post URN and its URL. Post metrics stay empty: reading a member's own
  post analytics needs a scope LinkedIn restricts.

### GitHub

Repository SEO uses this connection to read selected website files and open reviewed draft
pull requests. Browser sign-in alone does not grant repository access.

- **Operator.** Register a GitHub App with Contents and Pull requests read/write,
  Metadata read, and Checks, Commit statuses and Deployments read for verification.
  Enable **Request user authorization (OAuth) during installation** and register
  `<HUSH_PUBLIC_URL>/connections/callback/github` as its **Callback URL**. A setup-only
  installation callback is insufficient: Hush requires both the user authorization code
  and installation id, then verifies repository access with the user's GitHub token.
  Set `HUSH_GITHUB_APP_ID`, `HUSH_GITHUB_APP_SLUG`, `HUSH_GITHUB_PRIVATE_KEY` (base64 PEM),
  `HUSH_GITHUB_WEBHOOK_SECRET`, `HUSH_GITHUB_CLIENT_ID` and `HUSH_GITHUB_CLIENT_SECRET`;
  all six or none. The webhook secret is reserved; Hush does not consume webhooks yet.
- **Owner.** Connect → install on selected repositories → authorize the App. Only
  repositories the authorizing user can write to become destinations, with at most 500
  repositories considered per installation. The connection uses a read-only installation
  token scoped to that intersection. Each repository operation rechecks the user's access
  and mints a short-lived token for that repository and the required permissions only.
  Optional check/status/deployment read scopes are used only when the App has them.
- **Credentials.** The installation id and user OAuth access/refresh credentials stay in
  the encrypted vault; profile identity is never stored. Expiring user tokens refresh
  alongside the installation token. Existing installation-id-only credentials cannot be
  used, even while their old access token is unexpired: reconnect through the verified flow.
  Missing client configuration fails closed. Revoke ends the current Hush connection;
  uninstalling the App in GitHub ends its installation grant.
- **Review.** In the CMO chat, **SEO fixes** opens the repository panel. The owner selects
  the repository, base branch, website directory and public URL. A prepared change opens
  on Preview; Files, Diff and Checks show the exact saved patch. **Create pull request**
  approves that version only. GitHub receives an atomic commit on a separate branch and
  a draft PR. Hush never merges or deploys it.
- **Autopilot.** Separate consent allows routine edits to existing static HTML title and
  description values, up to the chosen limit of one to five draft PRs per UTC week. It
  also creates one weekly SEO task; the panel shows its cadence, time zone and next run
  before consent. Other changes still wait for review. Turning it off stops the task and
  revokes automatic PR creation; the CMO's work pause also blocks repository writes.
  Changing the repository disables this consent. Neither browser Auto approve nor the
  legacy `repo_prs` grant enables this workflow.
  Disabling or deleting the generated schedule also blocks automatic PR creation and
  retries; an owner can still approve an exact patch manually while only that task is off.
- **Verification.** Source reads are pinned to a commit. Structural checks are separate
  from application builds (not run by this workflow) and GitHub CI. A merged PR is not a
  deployment: Hush follows a successful production deployment for its exact merge commit,
  then checks the expected public-page output against the recorded baseline. No GitHub
  deployment evidence means the change stays Merged; it never implies a ranking result.
- **Recovery.** Approval and PR receipts are durable. API and worker scans resume only
  saved approval, with bounded retries, and recover an existing matching branch/PR after
  a lost response. The same database, vault key and provider configuration are required
  in both processes. Apply the `seo_workflow` database migration before deployment.

### WordPress (self-hosted)

- **Requirements.** WordPress 5.6 or later over **HTTPS** (WordPress refuses application
  passwords on plain `http`), the REST API reachable at `<site>/wp-json/`, and a user for
  Hush with the Author or Editor role: make a dedicated user, so revoking it revokes
  everything at once. Nothing to configure on the Hush server.
- **Owner, desktop.** Connections → WordPress → enter the `https` site URL → Approve in
  browser. The site's own Authorize application page opens in the system browser, naming
  the application "Hush" plus a six-character tag (so a reconnect never collides with a
  password the site still holds); Approve, and the browser hands the new application
  password to the desktop app over `hush://connections/wordpress`. The desktop checks the
  state and that the site is `https`, posts the password to the API in a request body, and
  never opens any other `hush://` path; the API accepts the hand-back only from the site
  entered at Connect (by origin, so a subdirectory install is fine). If the browser asks,
  allow it to open Hush. A site on a private or local host, with credentials or a
  non-default port, is refused at Connect with "Provider refused".
- **Owner, web.** Users → Profile → Application Passwords → name it Hush → Add New → copy
  the password once. In Connections → WordPress paste the site URL and
  `login:application password` (the WordPress user login, a colon, the password with or
  without its spaces).
- **What it does.** Articles become posts, live when the owner approved them and drafts
  under a standing grant ([Articles as HTML](#articles-as-html)); the destination is the
  site. SEO titles and descriptions (Yoast SEO, Rank Math) are protected fields that
  `POST /wp/v2/posts` cannot reach; install the companion plugin in
  [infra/wordpress-plugin](../infra/wordpress-plugin/README.md) and fixes to them apply
  through the API. Without it the fix is a handoff item (`manual`) with the exact text to
  paste.
- **Revoke.** Revoke in Hush deletes the secret; WordPress keeps the application password
  until it is revoked under Users → Profile → Application Passwords, so do that too.

### WordPress.com and Jetpack

- **Operator.** A WordPress.com app (developer.wordpress.com/apps) with the callback
  above; set `HUSH_WORDPRESS_COM_CLIENT_ID` and `HUSH_WORDPRESS_COM_CLIENT_SECRET`.
- **Owner.** Connect → authorize posts and media. The destinations are the sites the
  account can post to; Jetpack-connected self-hosted sites appear among them.
- **Expiry.** The token has no stated lifetime; a `401` marks the connection `expired` and
  the owner re-authorizes.

### Webflow

- **Owner.** Site settings → Apps & integrations → API access → generate a site token with
  CMS read and write; paste it. The destinations are the site's collections with their
  fields, so the card maps title, slug, body, summary and image. Items created under a
  standing grant are drafts (`isDraft`); publishing the site stays with the owner.

### Ghost

- **Owner.** Settings → Integrations → Add custom integration "Hush" → copy the Admin API
  key (`id:secret`); paste it with the site URL (`https://`). Hush signs five-minute Admin
  JWTs from it per request. The destination is the site; posts land published when the
  owner approved them, as drafts under a standing grant.

### Later

Shopify, Notion, Framer, Wix and Sanity are accepted by the contracts as token providers
(a key plus a shop domain, site id or project id where the provider needs one) and are not
offered until their adapters land in Phase 3. Reddit, Hacker News, TikTok and Instagram
have nothing to connect. Every Reddit item is the owner's to post: the Feed shows it with
the community and its self-promotion rule (copy that names the product must say the owner
works on it, or lint sends it back), and copies it before opening the subreddit's submit
page or the thread. From the bot's computer, "Open on the bot computer" opens the same page
on the bot's screen and hands the owner control; the owner pastes and presses Post.
Hacker News gets a checklist on the Communities page and never text to paste. Feed items
for X, LinkedIn, Reddit and Hacker News go by API or owner handoff: a publish item for one
of them on the `browser` path is refused at tool input. Browser work the owner authorizes
separately (a recurring plan's **Publish and reply**, or their own task in chat) posts and
replies from the bot's signed-in browser through the journal, within the schedule's
platform scope, per-platform daily caps and spacing, quiet hours and a daily total, with
the exact words kept on the Browser copy page and a signed-out platform skipped until the
owner signs in ([bot-templates](bot-templates.md#browser-growth-and-community-work)).
Until 2026-10-16 this page said the bot's computer refused input on social sites on
unreviewed runs (the hands-off gate); PRs #46 and #49 removed it. Hacker News is not a
browser-lane platform.

### Fake (development only)

`HUSH_CONNECTIONS_FAKE=1` with `NODE_ENV` not `production` offers a provider named Fake
that walks the whole path offline. Set `HUSH_VAULT_KEY` as well; the fake stores its token
like any other. Its authorize URL points at the API's own callback, so Connect returns at
once as Connected with two destinations: a social one that accepts X and LinkedIn items
(receipts shaped like X's: the remote id is a hash of the post text; a thread's later posts
are kept with its first) and **Fake blog**, a CMS with fields, which "publishes" to
`https://fake.invalid/<slug>`. It is never listed in production, whatever the variable
says.

## Using a connection

**Publish cards.** Every item on a publish card gets a **Send to** picker listing the
connected destinations that can carry it (X items to the X connection, LinkedIn to
LinkedIn, articles to any CMS) and **You post it** for handoff. The model may propose a
connected destination, which is preselected; the owner's pick wins, and a proposal whose
connection is gone becomes a handoff. Authorizing with a destination makes the item an API
item: the Feed shows it under **Going out** as **Sending…**, then under **Shipped** as
**Published** with the receipt (the remote id, and the URL for a CMS post), or **Failed**
with one of four fixed reasons:

| Reason | Means | Do |
| --- | --- | --- |
| Reconnect needed | The token is dead or the connection expired | Check the connection; Retry if it comes back Connected, else reconnect and authorize again from a fresh card |
| Rate limited | The provider refused for now | Retry later |
| Provider refused | The provider rejected the item (policy, length, duplicate) | Edit and authorize again |
| Could not reach | Network | Retry |

**Retry** re-queues the same item with the same idempotency key, so a retry after a lost
response never posts twice. An approved item still waiting for its delivery when the API
restarts is queued again by the ledger scan (every ten minutes) once its `scheduledFor` has
come, or ten minutes after its last write when it has none, under the same key; a delivery
that runs twice posts once. Stuck deliveries are rescanned: an item a crash caught mid-send
shows **Sending…** until, an hour after its last write, it is presumed dead. An article
is queued again under the same key: the CMS adapters find a post they already made by its
slug. An X or LinkedIn post is never sent again on its own, because neither can be asked
whether it went out: it fails with Could not reach, and the owner checks the account
before Retry. A delivery that breaks before reaching the provider, such as a
read that failed, is tried again at a scan at least ten minutes later (an hour for one
presumed dead); the third in a row fails it with Provider refused. An item whose source
page changed since the card was authorized is refused as stale rather than posted;
authorize it again from a fresh card. Nothing is `published` without a provider receipt.

**The Feed.** Scheduled runs propose instead of showing cards
([bot templates](bot-templates.md#proposals)). An X or LinkedIn post with a connected
account, or an article with a connected CMS, waits under **Needs you** for **Post** or
**Publish**: that tap is the approval, recorded on the item as `approvedAt`, and the item
goes out like an authorized card item. If the connection went meanwhile, the tap sends it
through the one connected account that carries the channel (a reconnect makes a new
connection, and the proposal follows it); with none, or several, it hands the item to the
owner instead. A proposal past its expiry is refused. **Edit** changes the copy first (an
X body of at most six posts, a LinkedIn body of at most 3,000 characters), and an article
is edited on its page, which the proposal follows until it is published: a tap on an
article whose page moved since the Feed loaded answers with the new copy instead of sending
it. Without a connected account the proposal waits as a handoff from the start.

**Standing grants.** On a publish card bound to a CMS or repository destination, the pane
offers "Let `<bot>` publish drafts here for 30 days". Authorizing with it creates a grant
(`cms_drafts`, or `repo_prs` for a repository) with a cap of items per day (5, at most 50)
and an expiry (30 days at most). A scheduled Content run may then file an article as a CMS
draft at that destination without a card; each shows in the Feed as a draft with its
receipt. Such an item names its grant (`grantId`): that is what makes it a draft and what
counts against the cap. An item the owner approved, on a card or in the Feed, names none,
goes live and uses no slot. `repo_prs` grants are recorded and revocable, but nothing opens
pull requests under them yet. Card grants never cover social posts. A CMS destination under
a live autopilot mandate for articles takes no drafts: the bot proposes there, live,
instead. The Feed's **Standing grants** section shows scope, destination, used today
against the cap, and expiry, with Revoke. `grants.list` returns card grants alone, so a
desktop built before autopilot never shows a mandate as a grant.

### Autopilot

The owner allows a channel once and its posts then go out on their own, within limits code
enforces. Two channels can: X posts (scope `x_posts`) at a connected X account, and live
articles (`cms_publish`) at a CMS that can put an article back to draft: WordPress,
WordPress.com, Ghost or Webflow. LinkedIn (its API terms want a tap per post), Reddit and
Hacker News (the owner posts), replies, comments, messages, likes, follows, ads, site fixes
and pull requests never do.

**Allow.** The Feed's Autopilot card opens a consent sheet; **Allow** (`autopilot.allow`)
sends one mandate per channel with the version of the consent text the owner read
(`CONSENT_VERSION`; another version is refused). It is refused with `MANDATE_REFUSED`
(`That account can’t run on autopilot.`, never which account or why) without a connections
hub, at a destination that is not connected or does not carry the channel, at a CMS that
cannot unpublish, or with the channel's skill turned off. A mandate is a standing grant row
that also carries its hold, gap, fee limit and consent version, and lasts 30 days.

| Channel | A day (default / most) | Apart at least | Waits in Going out | Fee limit |
| --- | --- | --- | --- | --- |
| X | 2 / 5 | 3 hours | 2 h (30 min to 12 h) | $5 every 30 days ($1 to $50) |
| Articles | 1 / 2 | 12 hours | 4 h (1 h to 24 h) | none |

Days, caps and quiet hours (9:00 PM to 8:00 AM unless the owner changes them, with
`autopilot.set` at the settings' version: a stale one is `CONFLICT`) count in the CMO
slots' zone. Change and Renew are an Allow again: the old mandate ends, its queued posts at
the same destination move to the new one, and others go back to the owner. **Turn off**
(`autopilot.turnOff`, or `grants.revoke` on the mandate's id) ends it, and its queued posts
go back to Needs you. A reconnect makes a new destination, so the owner allows it again.

**The gate.** Code decides each proposal, never the model: a plain proposal without a
mandate at its destination; held for the owner with a reason when the copy is sensitive,
had no explicit PASS from the critic this run, is the channel's first post (the owner taps
the first one once), the bot or channel is paused, or the fee limit is reached; refused to
the model when the channel's queue is full or no time is left before it would expire;
otherwise `scheduled`, at the first time that keeps its hold, the gap, the day's cap and
quiet hours. It waits in **Going out**, where **Stop** sends it back to Needs you, **Edit**
keeps its time and **Post now** sends it as the owner's own approval. At its time the send
is checked again (no hub: it waits; paused, ended or over the fee limit: back to the owner;
late, quiet or over the day's cap: moved to the next time that fits; nothing left before
its expiry: back to the owner). Held posts never block the channel. When their reason
clears (a pause lifted, the first post published, fees rolled off), code schedules them
again at the start of the next scheduled run, on Resume and on Allow; sensitive copy, copy
without a PASS and posts the owner stopped wait for the owner, and expire as any proposal
does.

**Fees.** X fees count in millicents over a rolling 30 days: what the posts sent cost, each
paid read of an autopilot post, every queued post's price, and posts whose send may have
gone out. Posts the owner approved are their own spend and never count.

**Breakers.** A channel pauses itself, and its queued posts go back to Needs you, when:

| Trigger | Pause |
| --- | --- |
| A send is refused for the account (`auth`), or its connection is gone | Reconnect |
| The provider rate-limits a send | Rate limited; lifts itself after 24 hours |
| The provider refuses a post | Refused |
| The last two autopilot posts at the destination failed | Two failures |
| A check finds an autopilot post removed (not by the owner's Take down) | Removed |
| Even a plain post would pass the fee limit | Fees used |
| The owner stopped three posts in a week under one mandate | Back to Ask: the mandate ends |

**Resume** (`autopilot.resume`) lifts a channel's pause, or the owner's **Pause** of the
whole bot, and schedules what came back. Every call answers the card's fresh view
(`autopilot.get`), and none is gated by the plan: Pause always works. Errors are fixed text;
logs carry ids and codes only.

**Check and Revoke.** Check makes one read call, shows the provider's label for the
account once and updates "Verified <time>", or marks the connection `expired` when the
token is dead. Revoke is final for that connection; connect again for a new one. It also
ends every grant and autopilot mandate at that connection (a targeted write that keeps any
pause), and posts queued under a mandate there go back to Needs you at their time. Expired
connections stay listed with Reconnect; revoked ones leave the view (the server keeps the
row, without its secret, so the Feed can still explain old items).

**Measurement.** With a Google connection, the Measure schedule's site snapshot queues
`analytics.pull`, which writes search and traffic aggregates into Results. It also queues
`cwv.pull`, which runs PageSpeed Insights against the product URL (no key needed;
`HUSH_PSI_API_KEY` only raises the quota) and writes the Site snapshot's `## Web vitals`.
Both need `HUSH_VAULT_KEY`: without it the server has no connections hub and reads nothing.

### Articles as HTML

CMSs take HTML, so `publish.deliver` converts the article's markdown (the page's body for a
page-bound item) with `markdownToHtml`, the parser the owner's preview uses: headings,
paragraphs, lists, quotes, fenced code, bold and italics and rules; links only to `https`,
`http` and `mailto` addresses (with `rel="noopener"`; any other link keeps only its text);
images as their alt text; every text escaped, so a `<script>` in the copy arrives as text.
A first heading that repeats the article's title is dropped, since the CMS shows the title
itself. Post blocks (a page's `` ```post `` drafts) are left out: they never reach a CMS.
WordPress (self-hosted and WordPress.com) renders a post's title and excerpt as HTML, so
those go out escaped too. An article the owner approved, on a card or in the Feed, or one
autopilot sends, goes live; one filed under a standing grant goes as a draft. With the
card's AI line on, every article that goes live ends with the paragraph *Drafted with AI.*
**Take down** on a live article puts it back to draft at the CMS. A page counts as already
gone only when the CMS itself answers so (WordPress `rest_post_invalid_id`, WordPress.com
`unknown_post`, Ghost `NotFoundError`, Webflow `resource_not_found`); any other 404, from a
proxy or a moved site, fails as `provider`, so a take down is never recorded for a page
that may still be live. An article never goes live over a page its slug finds that is not
live (the owner's own draft, or an article taken down): that delivery fails as `provider`
rather than publish the old page or report a draft as published.

## Rotating the vault key

Each `Secret` row records the `keyId` it was encrypted under, so two keys can coexist
while rows move from the old one to the new.

1. Generate a new key: `openssl rand -hex 32`.
2. Set `HUSH_VAULT_KEY` to the new key and move the old one to `HUSH_VAULT_KEY_PREVIOUS`
   (decrypt-only); restart the API and any external workers with the same pair of keys.
3. Every read re-encrypts under the new key: a delivery, a token refresh, a Check. To hurry
   the rest, press Check on each connection.
4. When `SELECT "keyId", count(*) FROM "Secret" GROUP BY "keyId";` shows only the new
   key, unset `HUSH_VAULT_KEY_PREVIOUS` in both processes and restart them.

A key that leaked: rotate as above at once, then revoke every connection from Hush, so the
providers invalidate what the leaked ciphertext could have decrypted, and let owners
reconnect. A lost key cannot be rotated: delete the `Secret` rows and the connections
show as needing reconnection.

## Troubleshooting

- **Provider not available.** The server has no client credentials for that provider, or
  the fake provider is running in production. Check `system.status.connections.providers`.
- **The API refuses to start naming `HUSH_VAULT_KEY`.** A provider is configured and the
  key is missing or not 32 bytes.
- **The callback lands on the web app, not the API.** With `HUSH_WEB_DIST` set, the API
  must serve `/connections` itself; with a separate web origin, the provider's registered
  callback must be the API's origin, not the web app's.
- **Google reconnects every week.** The consent screen is still in Testing; publish it to
  Production.
- **LinkedIn expired after two months.** Expected; reconnect. Hush cannot refresh it.
- **WordPress refuses the application password.** The site is on `http`, or the user cannot
  create application passwords (some security plugins disable them); the REST API must be
  reachable at `/wp-json/`.
- **The desktop did not pick up `hush://`.** The app registers the scheme on start, which
  macOS honours only for a packaged build (the bundle declares the scheme) and never for
  `electron .`; a Windows or Linux development run works too. The paste form always works.
- **Check passes but external deliveries fail.** Check that the API and worker use the
  same database, vault keys and provider configuration. An API Check does not configure
  the worker. Missing or mismatched credentials fail closed; inspect the ledger's fixed
  failure code rather than enabling request, payload or credential logging.
- **Autopilot posts stay in Going out past their time.** Check that the external worker
  is running, has the same connection configuration and can reach Postgres. A missing
  connections hub sends nothing. A pause, quiet hours or downtime may also defer a post:
  late posts move to the next time that fits, so downtime never sends a burst.
- **SEO fixes come back as manual.** The companion plugin is not active on the site, or the
  Hush user cannot edit that post.
