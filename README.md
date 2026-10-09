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

Bots reply through a provider-neutral runtime interface with two built-in providers:
the [Vercel AI Gateway](https://vercel.com/ai-gateway) and
[NEAR AI Cloud](https://docs.near.ai/), whose models run inside trusted execution
environments (private inference). Add a key and restart:

```bash
cp .env.example .env   # paste a key into AI_GATEWAY_API_KEY or NEAR_AI_API_KEY
pnpm dev
```

`HUSH_MODEL` picks the gateway model (default `anthropic/claude-sonnet-4.5`) and
`NEAR_AI_MODEL` the NEAR AI model (default `z-ai/glm-5.3-flash`); use vision-capable
models so the bot can see its screen. With both keys set, `HUSH_AGENT_RUNTIME=near`
selects NEAR AI. Without a key the composer stays disabled.
`HUSH_AGENT_RUNTIME=scripted` runs a deterministic offline runtime instead — no key,
no network.

### Task sessions

Open a bot and choose **Sub task** to open a separate chat directly. Each task has
its own conversation, run, cancellation, and desktop screen; switching chats does
not stop the work. Tasks share their parent bot's current skills, files, and browser
sign-ins. A Confidential bot's tasks stay on that bot's confidential machine.
The owner's physical computer is handed to only one conversation at a time.

The first message names and starts a blank subtask. A **Parent › title** breadcrumb
returns to the parent conversation; existing subtasks stay grouped in the sidebar.
Up to 20 task sessions can belong to a bot without counting as additional subscribed
bots. Concurrent desktop capacity still depends on the configured computer backend.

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

With Docker running and `HUSH_COMPUTER=docker` set, subscribed accounts can start a
Local container computer: a sandboxed Linux desktop
(Debian, Openbox, a three-app dock with Chromium, a terminal and a file manager) with a
persistent home under `DATA_DIR/homes/<machineId>`. It is one machine per account, not
per bot: every Local container bot of the account shares it — files, shell and browser
sign-ins included, so signing in once serves them all — and each bot drives its own
screen on it, so several can work at once. Cloud bots share one cloud machine the same
way; only a Confidential bot gets one of its own. Confidential needs a cloud computer
(`HUSH_COMPUTER_CLOUD`) plus a private model (`NEAR_AI_API_KEY`) and never runs on the
gateway. Bots stay apart by personality and workspace, not by machine. Homes from before machines were shared stay
untouched under `DATA_DIR/homes/<botId>`; copy across anything you still need. The image
builds automatically from `infra/computer` on first use, or ahead of time:

```bash
docker build -t hush/computer:local infra/computer
```

Each bot reaches it through shell, file, screenshot, and desktop-action tools; the app
streams the bot's live screen and shows where it is pointing while it works. You can
**take over** a bot's screen at any time — that bot pauses and sees nothing until you
**return control**, while the others keep working — and the bot can ask you to step in
for sign-ins and codes instead of typing them itself. The container runs unprivileged
(CapDrop ALL, no-new-privileges, resource limits), and its in-container control server
accepts only token-bearing requests from the API on loopback. Set
`HUSH_COMPUTER_RUNTIME=runsc` to run computers under gVisor when it is installed, or
`HUSH_COMPUTER=none` to run without computers.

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

## Privacy model

- An account is a random 120-bit number. Onboarding collects nothing else; there are no
  email, name, phone, or IP columns anywhere.
- Credentials are stored only as SHA-256 hashes. The account number appears once, in the
  onboard response, and is never logged; session tokens are never logged.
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
| `packages/adapters`  | Vercel AI Gateway runtime, Docker computers, offline fakes |
| `packages/db`        | Prisma schema + Postgres repositories       |
| `infra/api`          | Production API image (web UI, API, migrations) |
| `infra/compose`      | Postgres for `HUSH_REPOS=prisma`            |
| `infra/computer`     | Bot computer image + in-container control server |
| `infra/gcp`          | Terraform, manifests and scripts for the GCP pilot |

## Commands

`pnpm dev` · `pnpm check` · `pnpm test` · `pnpm format` · `pnpm db:generate` · `pnpm db:migrate`

The landing page runs on its own: `pnpm --filter @hush/site dev` (http://127.0.0.1:5186).

## License

Apache-2.0. Copyright 2026 Hush contributors.
