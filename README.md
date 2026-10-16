# Hush

Hush is a privacy-first platform for persistent AI bots.
You onboard with a random account number — no email, no name, no PII, ever.
The whole stack is open source and self-hosted; no hosted vendor is required.

## Quick start

No Docker, no database. The API runs on in-memory repositories; data is lost on restart.

```bash
pnpm install
pnpm dev
```

Open http://127.0.0.1:5175 and create an account. Save the account number it shows —
it is shown exactly once and cannot be recovered.

## Talking to bots

Bots reply through a provider-neutral runtime interface backed by the
[Vercel AI Gateway](https://vercel.com/docs/ai-gateway). Inference is standard: the
gateway and the model's provider see what a run sends. Add a key and restart:

```bash
cp .env.example .env   # paste a key into AI_GATEWAY_API_KEY
pnpm dev
```

`HUSH_MODEL` picks the gateway model (default `xiaomi/mimo-v2.6-pro-ultraspeed`); use a
vision-capable model so the bot can see its screen. Without a key the composer stays
disabled.
`HUSH_MODELS` lists more gateway models owners can pick under the composer, comma-separated.
`HUSH_AGENT_RUNTIME=scripted` runs a deterministic offline runtime instead — no key,
no network.

### Task sessions

Open a bot and choose **Sub task** to open a separate chat directly. Each task has
its own conversation, run, cancellation, and desktop screen; switching chats does
not stop the work. Tasks share their parent bot's current skills, and the account's
one machine — files and browser sign-ins included — with every other bot.
The owner's physical computer is handed to only one conversation at a time.

The first message names and starts a blank subtask. A **Parent › title** breadcrumb
returns to the parent conversation; existing subtasks stay grouped in the sidebar.
Up to 20 task sessions can belong to a bot without counting as additional subscribed
bots. Concurrent desktop capacity still depends on the configured computer backend.

### CMO bot

Choose **CMO** for product research, campaigns, content and community work. Its twelve
skills share a product Space with the brief, voice, campaign, channel notes and results.
Confirm **Keep working** on a campaign to schedule recurring preparation. Select
**Publish and reply** to also authorize daily **Growth** and **Follow-up** browser runs
on the selected social channels: X, Threads, Instagram, Reddit, LinkedIn, Discord,
Facebook, TikTok or YouTube. Sign in privately when the bot requests an app; it then
uses that session for useful posts, comments, product questions and community support
without asking about every action. The goal is qualified interest and product adoption,
with honest product affiliation and evidence for claims.

Browser submissions use a persistent action journal and saved checkpoints. Uncertain
submissions are inspected before retrying, and browser-observed outcomes remain separate
from API-confirmed Feed receipts. Feed preparation and connected X/CMS autopilot retain
their existing approvals and limits; browser work cannot bypass a queued Feed item.
Pause work or disable its schedule to stop subsequent actions. These are scheduled
browser checks, not a real-time Discord gateway or native API integration for every
platform. Computers and model access must be configured; access challenges and media
requirements can still need the owner. Details in [docs/bot-templates.md](docs/bot-templates.md).

### Connections

Under **Settings → Connections** an owner connects their own accounts once through the
providers' official APIs: Google (Search Console and GA4, read-only), X, LinkedIn, a GitHub
App, WordPress (self-hosted or WordPress.com), Webflow and Ghost. A publish card then offers
each item a connected destination, and a Feed proposal goes to the connected account; the
Feed shows it going out, published with the provider's receipt, or failed with a fixed
reason and a Retry. The owner can let a bot file CMS drafts on a schedule for up to 30
days, capped per day; social Feed delivery follows per-item approval or its saved API
autopilot mandate. Browser campaigns use the separate Publish and reply choice above.
Results fill from the owner's own search and traffic aggregates. Tokens are stored
only as AES-256-GCM ciphertext under a server key, never logged, and deleted (with a
best-effort revoke at the provider) when the owner revokes the connection; the row keeps no
handle, email or label. Nothing is configured by default: each provider appears only when
the operator sets its client credentials and `HUSH_VAULT_KEY`, and `HUSH_CONNECTIONS_FAKE=1`
offers an offline provider for development. Setup per provider, costs and key rotation are
in [docs/connections.md](docs/connections.md).

### Agent email and cards

Open **Mailbox** below Spaces for one workspace inbox, shared by every bot and task
session. Browse messages side by side with their conversation. Open the computer
panel for workspace cards, balances, and bot assignments; the panel opens only when requested.
These optional integrations stay disabled until configured on the API server.

- **AgentMail:** set `AGENTMAIL_API_KEY` for an existing verified organization.
  Hush uses a separate pod for each owner and can create or select one workspace inbox and
  display its threads. The adapter needs pod and inbox read/create permissions plus
  message read permission. Mail is displayed as plain text; external images and
  attachments are not fetched automatically.
- **Agentcard Issuing:** set `AGENTCARD_CLIENT_ID`, `AGENTCARD_CLIENT_SECRET`, and a
  registered `AGENTCARD_RETURN_URL` for production hosted setup.
  `AGENTCARD_MODE=sandbox` is the default. In sandbox, Hush prepares one $100
  multi-use test card per owner using a deterministic synthetic identity; no
  return URL or personal details are needed for this path. Both API and MCP mode
  must confirm sandbox before provisioning. Provider readiness failures leave
  setup pending, with an explicit retry instead of repeated background attempts.
  Cards begin unassigned. Assign one card to several parent bots, or create
  separate cards with separate limits. Each card's limit is shared by its assigned
  bots and their task sessions. Hush shows only masked card summaries and card
  balances, never an inferred account cash balance. Production verification and
  funding remain with Agentcard; existing-card Vault enrollment is not used.

Configure `AGENTCARD_MODE=production` only with `HUSH_REPOS=prisma`; volatile
repositories cannot enable real cards. Provider credentials stay in server configuration,
access tokens stay in memory, and database bindings contain opaque identifiers only.
Bots and task sessions can read the shared mailbox on demand; raw mail tool results
are transient and are not stored in chat events or history. This release does not expose
email sending, card numbers, or payment execution to the agent runtime.

Provider references: [AgentMail](https://docs.agentmail.to/) and
[Agentcard Issuing](https://docs.agentcard.sh/getting-started).

## Bot computers

With `HUSH_COMPUTER_CLOUD` set to `e2b` or `daytona` (see `infra/e2b` and
`infra/daytona`), subscribed accounts get a cloud computer: a sandboxed Linux desktop
(Debian, Openbox, a three-app dock with Chromium, a terminal and a file manager) built
from `infra/computer`. It is one machine per account, not per bot: every bot of the
account shares it — files, shell and browser sign-ins included, so signing in once
serves them all — and each bot drives its own screen on it, so several can work at once.
Bots stay apart by personality and workspace, not by machine.

Each bot reaches it through shell, file, screenshot, and desktop-action tools; the app
streams the bot's live screen and shows where it is pointing while it works. You can
**take over** a bot's screen at any time — that bot pauses and sees nothing until you
**return control**, while the others keep working — and the bot can ask you to step in
for sign-ins and codes instead of typing them itself. The machine's control server
accepts only token-bearing requests derived from the API's secret. Leave
`HUSH_COMPUTER_CLOUD` empty to run without computers.

## Desktop

Hush is primarily a desktop app; Electron hosts the same web UI. With the dev stack
running (`pnpm dev`):

```bash
pnpm --filter @hush/desktop dev
```

## With Postgres

```bash
cp .env.example .env   # set POSTGRES_PASSWORD and mirror it in DATABASE_URL
docker compose --env-file .env -f infra/compose/docker-compose.yml up -d
pnpm db:generate
pnpm db:migrate        # applies the committed migrations; needs the database running
HUSH_REPOS=prisma pnpm dev
```

For an existing database, review the additive SQL upgrades under
`packages/db/prisma/upgrades` and apply the relevant task-session and agent-resource
upgrades with writers stopped and a tested backup. They preserve existing conversations.
Regenerate the Prisma client after updating the schema.

Workspace channels and their text messages use the additive migration
[`20261015010000_workspace_channels`](packages/db/prisma/migrations/20261015010000_workspace_channels/migration.sql).
For self-hosted Postgres deployments following this repository's migration history, run
`pnpm db:generate` and the normal `pnpm db:migrate` before starting the updated API. The
`general` and `announcements` channels are created once when a workspace's channels first open.
Memory mode needs no migration and does not retain channels after restart.

## Privacy model

- An account is a random 120-bit number. Onboarding collects nothing else; there are no
  email, name, phone, or IP columns anywhere.
- Hush credentials are stored only as SHA-256 hashes. The account number appears once, in
  the onboard response, and is never logged; session tokens are never logged. Tokens an
  owner connects to third-party accounts are the one exception: ciphertext in one table,
  decrypted only by an adapter, never logged, revocable.
- No analytics, no telemetry, no third-party calls in the core product.
- Losing the account number loses the account. That is the design, not a bug.

## Layout

| Path                 | What                                        |
| -------------------- | ------------------------------------------- |
| `apps/api`           | Hono + oRPC server                          |
| `apps/desktop`       | Electron shell bundling the web UI, with in-app updates |
| `apps/site`          | Landing page (static; no analytics)         |
| `apps/web`           | SolidJS + Vite client                       |
| `apps/worker`        | graphile-worker jobs                        |
| `packages/core`      | identity, domain, repositories, services, agent + computer interfaces, run executor |
| `packages/contracts` | oRPC contract + zod schemas                 |
| `packages/adapters`  | AI Gateway runtime, E2B and Daytona computers, offline fakes |
| `packages/db`        | Prisma schema + Postgres repositories       |
| `infra/api`          | Production API image (web UI, API, migrations) |
| `infra/compose`      | Postgres for `HUSH_REPOS=prisma`            |
| `infra/computer`     | Bot computer image + in-container control server |
| `infra/gcp`          | Terraform, manifests and scripts for the GCP pilot |
| `infra/wordpress-plugin` | Companion plugin exposing Yoast and Rank Math SEO fields to connected bots |

## Commands

`pnpm dev` · `pnpm check` · `pnpm test` · `pnpm format` · `pnpm db:generate` · `pnpm db:migrate`

The landing page runs on its own: `pnpm --filter @hush/site dev` (http://127.0.0.1:5186).

`HUSH_AGENT_RUNTIME=scripted HUSH_COMPUTER_CLOUD=fake pnpm dev` runs the CMO's Growth and
Follow-up offline: the scripted model on in-memory computers (the `hush-dev-growth` launch entry).

## License

Apache-2.0. Copyright 2026 Hush contributors.
