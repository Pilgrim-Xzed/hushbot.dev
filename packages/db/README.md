# @hush/db

Prisma schema and Postgres repositories for Hush. `createPrismaRepos(prisma)` implements
the `@hush/core` repository interfaces; the API selects it with `HUSH_REPOS=prisma`.

The schema, the reviewed migration history in `prisma/migrations` (starting from the `init`
baseline) and reviewed data-upgrade scripts are committed. For a **new, empty database**, with
Postgres running (see the root README):

```sh
pnpm db:generate   # client into src/generated
pnpm db:migrate    # apply the committed migration history
```

A schema change ships as a new reviewed migration: `pnpm --filter @hush/db exec prisma migrate dev
--create-only --name <change>` against a local database, then review the SQL before committing.

## Upgrading an existing database

Reply threads add two nullable source ids to `Bot`. Apply the reviewed
`20261015020000_bot_reply_threads` migration, or for a legacy database without migration
history, `prisma/upgrades/bot-reply-threads.sql` using the backup and stopped-writer procedure
below. Existing bots, task sessions and messages are unchanged. The source ids never grant
access: core checks the source conversation and its root against the owner before using them.

Stage 1 adds four nullable columns: `Run.outcome` and `Run.reason` (how a run concluded, as
closed codes), `Run.stopRequestedAt` (when its owner asked it to stop) and `Bot.archivedAt`
(when a task session was archived). Apply the reviewed `20261016000000_run_outcome_archive`
migration, or for a legacy database without migration history,
`prisma/upgrades/run-outcome-archive.sql`
(`pnpm --filter @hush/db exec prisma db execute --file prisma/upgrades/run-outcome-archive.sql`,
then `pnpm --filter @hush/db generate`) using the backup and stopped-writer procedure below; it
fails on a second run. Existing runs read as outcome unknown, never achieved, and existing bots
and task sessions as open. The columns hold codes and timestamps only, never message text.

The current schema adds `TeamMember` and `TeamInvite`, and moves `Space` and `Page` ownership
from `botId` to `teamId`. The memory repository needs no database setup. Existing Postgres
documents require the backfill below; **do not use an unreviewed migration or `db push` to
drop their `botId` columns**.

### Workspace document backfill

[`prisma/upgrades/workspace-spaces.sql`](prisma/upgrades/workspace-spaces.sql) is a one-time,
transactional upgrade for the legacy bot-scoped tables. It:

- Derives each space's workspace through `Space.botId → Bot.userId → Team.ownerId` and
  copies that workspace to its pages. Membership in someone else's team grants no access.
- Rejects a space without an owned team, mismatched page ownership, or a parent in another
  space. It does not invent ownership, delete invalid rows, or print their content.
- Preserves ids, names, page bodies, nesting, positions, revisions, authors and timestamps.
- Replaces the bot foreign keys and indexes only after the backfill succeeds. Deleting a
  bot then leaves documents intact; deleting their workspace or space still cascades.

If the merged workspace exceeds the 20-space creation limit, every existing space remains;
only new space creation is blocked until the workspace is below that limit.

Before deployment, take a restorable backup and test the upgrade on a development copy.
Stop the API, workers and any other writers for the schema/code change; old and new app
versions cannot run concurrently against this schema. The script obtains exclusive table
locks and aborts after ten seconds if a lock cannot be acquired. Any error rolls back the
transaction; investigate it before retrying. Do not bypass its ownership checks. Running
the script a second time fails without modifying the migrated documents.

For a database **with a local Prisma migration history**, create a draft against the copy:

```sh
pnpm --filter @hush/db exec prisma migrate dev --name workspace_spaces --create-only
```

Replace the generated `Space`/`Page` alteration statements with the reviewed upgrade script;
keep any unrelated additive changes, including missing membership tables. Review the full
migration, apply it on the copy, and confirm document counts, nesting and owner access. Ship
that local migration history with the deployment, then apply it to the backed-up database:

```sh
pnpm db:migrate
pnpm db:generate
```

For a legacy database **without migration history**, after the same backup and copy test,
run the upgrade directly using the database configured in `packages/db/prisma.config.ts`:

```sh
pnpm --filter @hush/db exec prisma db execute --file prisma/upgrades/workspace-spaces.sql
```

Only after that succeeds, synchronize any remaining additive schema changes and generate
the client. This step can create the membership tables if they were not already present:

```sh
pnpm --filter @hush/db exec prisma db push
pnpm db:generate
```

Do not accept a reset or data-loss prompt. Review reported drift before proceeding. Resume
the new application only after the entire schema update succeeds. To roll back after a
successful commit, restore the backup together with its matching app version; documents
created in the new workspace model do not have a unique former bot to reverse-map.

### Team membership

`TeamMember` and `TeamInvite` are additive. They do not change existing team ownership,
subscriptions, bots or chat access. Invitation tokens are stored only as SHA-256 hashes.
If documents are already workspace-scoped, use the same reviewed local migration workflow
for missing tables, or `db push` only where no migration history is in use. `migrate deploy`
alone cannot add tables without generated migrations.

### Offline verification

`pnpm --filter @hush/db test` executes the actual upgrade SQL in disposable in-memory
Postgres (PGlite), using fake fixtures. It covers data preservation, owner mapping, bot and
workspace deletion, hierarchy cascades, empty databases, invalid legacy data rollback and
retry. No running database, network connection, or real credentials are needed. Test your
own database copy as well, since local schema drift is specific to each deployment.

### Repository SEO workflow

`20261013030000_seo_workflow` adds `SeoBinding` and `SeoChange`. These tables keep the
selected repository, bounded before/after patches, exact-version approval, retry state,
weekly PR reservations and provider receipts. Credentials remain in the encrypted vault;
no provider profile or contact columns are added. Bot deletion cascades to its SEO work.

Apply the committed migration with `pnpm db:migrate` for databases using this repository's
migration history. For a legacy database without that history, the reviewed transactional
[`prisma/upgrades/seo-workflow.sql`](prisma/upgrades/seo-workflow.sql) creates these tables
once. Follow the backup, test-copy and stopped-writer procedure above, then regenerate the
Prisma client. Memory repositories require no upgrade. Offline tests cover schema
creation, ownership isolation, version conflicts, pending-work selection and cascades.

### Bot task sessions

`Bot.parentBotId` and `Bot.task` are nullable additions. Existing bots keep their original
conversation; task sessions store independent messages, runs, event cursors and schedules.
The parent foreign key removes its task sessions if the parent is deleted.

[`prisma/upgrades/bot-task-sessions.sql`](prisma/upgrades/bot-task-sessions.sql) applies these
additions without rewriting existing conversations. With the API and workers stopped,
apply this reviewed upgrade through your local migration history, or run it directly if
the database has no migration history:

```sh
pnpm --filter @hush/db exec prisma db execute --file prisma/upgrades/bot-task-sessions.sql
pnpm db:generate
```

Test a restorable backup first. This script runs once in a transaction and takes no action
on existing message contents. Offline PGlite tests cover preservation, session history and
parent deletion cascades.

### Optional agent cards

[`prisma/upgrades/agent-cards.sql`](prisma/upgrades/agent-cards.sql) is the initial upgrade
for opaque provider accounts and idempotent issuance intents. Then apply
[`prisma/upgrades/agent-card-assignments.sql`](prisma/upgrades/agent-card-assignments.sql)
to replace the legacy single-bot assignment with `AgentCardAssignment`. A card can be
shared with several parent bots, and a bot can have several cards. These relationships do
not duplicate a card or its budget. Existing unassigned workspace cards remain unassigned.

The assignment upgrade copies every valid legacy assignment before removing
`AgentCardRecord.assignedBotId`. It preserves account/card identifiers, request hashes,
pending intents, card types and timestamps. A legacy assignment to another owner's bot
or a task session aborts the transaction without changing data. Removing a bot deletes
only its assignment rows; it does not delete the issuance intent or close a provider card.

Neither table stores contact details, card credentials, provider access tokens or hosted
setup URLs. Bot and conversation data is unchanged. Production Issuing requires durable
Prisma storage so a restart cannot lose ownership or issuance idempotency keys.

### Optional workspace mailbox

[`prisma/upgrades/agent-mail-bindings.sql`](prisma/upgrades/agent-mail-bindings.sql) is the
initial per-bot mailbox upgrade. Then apply
[`prisma/upgrades/agent-mail-workspace.sql`](prisma/upgrades/agent-mail-workspace.sql)
to keep one active mailbox selection per workspace. The resulting row stores only the
opaque workspace ID and a SHA-256 mailbox handle, with the hash format check retained.

**Existing per-bot selections are intentionally consolidated.** Within each workspace,
the selection with the first bot ID in bytewise order becomes the primary mailbox.
Other local per-bot associations are removed; no provider inboxes or messages are deleted.
Those inboxes remain discoverable through the workspace's provider pod and can be selected
again. Review the intended primary selection on the database copy before deployment.
Invalid cross-owner or task-session bindings abort the entire upgrade. Deleting a bot no
longer clears the workspace's mailbox selection; deleting the workspace still does.

### Applying integration upgrades

Fresh databases should use the current Prisma schema directly. Existing databases need
the initial upgrade only when its tables do not yet exist, followed by the corresponding
assignment/workspace upgrade. Apply the bot-task-session addition first if `Bot.parentBotId`
is missing: the integration upgrades validate that assignments target parent bots.

For databases without local migration history, the complete sequence for missing
integration tables is:

```sh
pnpm --filter @hush/db exec prisma db execute --file prisma/upgrades/agent-cards.sql
pnpm --filter @hush/db exec prisma db execute --file prisma/upgrades/agent-card-assignments.sql
pnpm --filter @hush/db exec prisma db execute --file prisma/upgrades/agent-mail-bindings.sql
pnpm --filter @hush/db exec prisma db execute --file prisma/upgrades/agent-mail-workspace.sql
pnpm db:generate
```

Skip initial scripts whose tables already exist. For installations with migration history,
include the applicable reviewed SQL in a local migration instead. Back up and test a copy,
stop all writers, and deploy matching application code after the upgrade succeeds. The new
scripts lock affected tables, abort after ten seconds of lock contention, and roll back on
error. They run once; a repeated run fails without modifying the upgraded data. Do not use
`db push` to drop old assignment columns before their backfills. Rollback after a successful
upgrade requires restoring the backup and its matching application version.

Offline PGlite tests cover issuance preservation, shared-card relationship cascades,
deterministic mailbox selection, invalid legacy ownership rollback, empty tables and retry.

### Bot templates

The `bot_templates` migration adds nullable template identity, reserved Space ID, and setup
status to `Bot`. Existing bots remain ordinary bots; no chats or documents change. The
CMO kit commits its Space, three pages, enabled skill and ready status together. A failed
kit leaves the bot pending for retry; completed kits are never rebuilt over owner edits.

For a database without migration history, apply the reviewed one-time
[`prisma/upgrades/bot-templates.sql`](prisma/upgrades/bot-templates.sql) with writers stopped
after testing a restorable backup, then regenerate the client. Use the committed migration
for databases with the repository migration history. No external service is required.

### Message context tokens

The `message_context_tokens` migration adds a nullable, non-negative `Message.contextTokens`:
the token count of a reply's latest model call, shown as the composer's context ring. It is
a count only, never content. Existing messages keep no count; nothing else changes.

For a database without migration history, apply the reviewed one-time
[`prisma/upgrades/message-context-tokens.sql`](prisma/upgrades/message-context-tokens.sql)
with writers stopped after testing a restorable backup, then regenerate the client.

### CMO work ledger

The `marketing_items` migration adds `MarketingItem`: the CMO bot's ledger of proposed,
authorized and shipped work, with its liveness checks and metric samples as JSON. The
title, body and rule are user content; the one URL column is the owner's own site and a
check constraint refuses it on every other channel. No handle or address is stored.
`Run.steps` and `Run.tokens` meter a settled run (counts only, null for existing runs), and
`Schedule.slot` and `Schedule.model` mark a template-owned slot and the owner's model
choice (null for existing schedules). Existing chats, runs and schedules are unchanged.

For a database without migration history, apply the reviewed one-time
[`prisma/upgrades/marketing-items.sql`](prisma/upgrades/marketing-items.sql) with writers
stopped after testing a restorable backup, then regenerate the client. It runs once in a
transaction; a repeated run fails without modifying stored rows. Offline PGlite tests cover
preservation, the constraints, bot deletion cascades and retry.

### Connections and the vault

The `connections` migration adds `Connection`, `Secret` and `StandingGrant`, and gives
`MarketingItem` a nullable `destinationId` ("<connectionId>:<targetId>") and `failure`
(one of `auth`, `rate_limit`, `provider`, `network`). Existing items carry neither.

A `Connection` row holds ids and status only: the bot, the owner (so account deletion
revokes everything), the provider, kind, status, granted scopes, the provider's own names
for the owner's destinations (collections, blogs, repos, sites, properties), and opaque
ids of vault records. No token, handle, email or account label is ever stored; a label is
fetched on an explicit Check and returned once. Check constraints keep a connected
connection pointing at exactly one secret and a revoked one at none, with `revokedAt` set.
The single-use `stateHash` (sha256 hex) and both secret ids are unique.

`Secret` is the envelope vault's table, written only by the adapter: AES-256-GCM ciphertext
under the key `keyId` names, with a 96-bit nonce per record (enforced) and the row id as
associated data. Nothing in it decrypts without `HUSH_VAULT_KEY`. Vault records are not
tied to a bot by foreign key, so a plain `DELETE` of a bot or owner leaves their ciphertext
behind; the application revokes connections (deleting their secrets) before it deletes a
bot or an account. A record no connection names can be removed at any time.

`StandingGrant` bounds card-less publishing: drafts or pull requests only, a daily cap of
at most fifty, and an expiry at most thirty days after creation, all enforced by check
constraints. "Used today" is derived from the ledger: the bot's items that name the grant
in `grantId`, created since 00:00 UTC. The rows, repository interfaces and
`ConnectionConflictError` are `@hush/core`'s; this package only implements them.

For a database without migration history, apply the reviewed one-time
[`prisma/upgrades/connections.sql`](prisma/upgrades/connections.sql) with writers stopped
after testing a restorable backup, then regenerate the client. It runs once in a
transaction; a repeated run fails without modifying stored rows. Offline PGlite tests cover
preservation, every constraint, bot and owner deletion cascades and retry.

### Feed approvals

The `marketing_item_approvals` migration adds six nullable `MarketingItem` columns:
`approvedAt` (when the owner tapped Post or Publish in the Feed), `grantId` (the standing
grant an item went out under, a plain column), `proposedHash` (sha256 hex of the body the bot
proposed, so an owner's edit is measurable without keeping the old text), for Reddit
only, `community` ("r/<name>") and `inReplyTo` (the answered thread or comment as
`<post>` or `<post>/<comment>`: an id, never its text or URL), and `deliveryAttempts` (how
many deliveries in a row broke before the provider was called, 1 to 3; the third fails the
item, and any status change clears it). Check constraints keep the hash hex, the two Reddit
columns on Reddit items in those shapes, and the count small.

Until now a card-less `api` item was a grant's by definition. The upgrade names that grant:
the newest one the bot held at the item's destination when the item was made. Card items,
browser and handoff items keep no grant. A grant's daily use then counts `grantId`, so an
item the owner approved in the Feed uses no grant slot and is delivered live, not as a draft.

`nextCheckAt` becomes the time the ledger scan next reads an item: a published item's next
liveness check, as before, an approved `api` item's delivery (at `scheduledFor`, or ten
minutes after its last write, and never sooner than that after a delivery that broke), so a
delivery the in-process queue lost on a restart is queued again, or a delivering `api`
item's retry an hour after its last write, so a delivery a crash cut short is tried again
under the same idempotency key. The upgrade sets it on existing approved and delivering
`api` items that name a destination (nothing can deliver one without): **any such item
still waiting for its delivery goes out once the new version runs.** Review them on the
database copy (`status IN ('authorized', 'delivering') AND path = 'api' AND "destinationId"
IS NOT NULL`) before deploying.

For a database without migration history, apply the reviewed one-time
[`prisma/upgrades/marketing-item-approvals.sql`](prisma/upgrades/marketing-item-approvals.sql)
with writers stopped after testing a restorable backup, then regenerate the client. It runs
once in a transaction; a repeated run fails without modifying stored rows. Offline PGlite
tests cover the backfill, preservation of every other column, the constraints and retry.

### Autopilot

The `marketing_autopilot` migration lets a standing grant also be an autopilot **mandate**:
`x_posts` or `cms_publish`, under which X posts or live articles go out on their own after a
hold the owner can stop. The scope check now lists those two beside `cms_drafts` and
`repo_prs`, and six nullable columns carry what a mandate needs: `holdMinutes` and
`minGapMinutes` (0 to 10080), `feeCapMillicents` (X fees per rolling 30 days, in millicents),
`consentVersion` (the consent text the owner allowed, 1 or more), and a breaker's `pausedAt`
and `pauseReason` (`removed`, `reconnect`, `rate_limit`, `refused`, `failures`, `spend`, or
`stops` when three Stops ended it). A check constraint keeps every one of them off card
grants, and on a mandate requires the hold, the gap and the consent version, with a fee limit
exactly when it covers X. The existing cap and thirty-day bounds apply to mandates too.

`MarketingItem` gains five nullable columns: `needs` (why a proposal waits for the owner:
`first_post`, `sensitive`, `check`, `budget`, `paused`, `missed` or `stopped`, and only while
its status is `proposed`), `stoppedAt` and `takenDownAt` (the owner's Stop and Take down),
`chargedMillicents` (what sending it cost, never negative) and `remoteParts` (a JSON array of
the ids of an X thread's replies after its head, at most five, on X only). They are ids,
codes, times and counts: no text, handle or URL.

`MarketingAutopilot` holds one row per bot, created at its first Allow or change: the
bot-wide `pausedAt`, quiet hours as minutes of the local day (`quietFrom` 1260 and `quietTo`
480 by default, 9:00 PM to 8:00 AM), `discloseAi` (off by default) and a `version` every save
is checked against. It holds no content and goes with its bot.

Mandates change only through targeted writes: a pause or resume writes `pausedAt` and
`pauseReason`, and a revoke writes `revokedAt` (and `stops`), each only while the grant is
unrevoked, so a stale pause can never bring a revoked mandate back. The blind grant update
writes card-grant columns only. Existing grants and items carry none of the new values; there
is no backfill and no new index, since the ledger scan's `nextCheckAt` already covers queued
items.

For a database without migration history, apply the reviewed one-time
[`prisma/upgrades/marketing-autopilot.sql`](prisma/upgrades/marketing-autopilot.sql) with
writers stopped after testing a restorable backup, then regenerate the client, before the API
that reads these columns deploys. It runs once in a transaction that gives up after ten
seconds of lock contention; a repeated run fails without modifying stored rows. Offline
PGlite tests cover preservation, every constraint, the settings row's defaults and cascade,
both scripts building the same shape, and retry.

### Pause recurring CMO work

`20261013010000_cmo_work_pause` adds the nullable `MarketingAutopilot.workPausedAt` timestamp.
It pauses scheduled preparation and automatic publishing independently of `pausedAt`, which
continues to pause publishing only. Existing rows start with no work pause. Resuming work
preserves individual schedule choices and any separate publishing pause; missed occurrences
do not catch up in a burst. An external action already in flight can still finish.

Apply the migration before starting the updated API and worker, then regenerate the Prisma
client. For databases without migration history, use
[`prisma/upgrades/cmo-work-pause.sql`](prisma/upgrades/cmo-work-pause.sql) after the existing
marketing-autopilot upgrade, with writers stopped and a tested backup. The script is one-time
and transactional. The memory adapter needs no migration.

### Private computer sign-in

`20261013020000_computer_sign_in` adds `ComputerSignIn`, with at most one active row per
owner. The row protects the shared computer across bots and API/worker restarts. It stores
opaque IDs, a catalog app ID and a timestamp; no credentials or browser contents. Only an
explicit completion naming the current hold may delete it. A foreign key prevents deleting
the originating bot while its sign-in remains active.

Apply this migration and regenerate the Prisma client before starting the updated API and
worker together. Mixed versions cannot enforce the new computer boundary. For installations
without migration history, use [`prisma/upgrades/computer-sign-in.sql`](prisma/upgrades/computer-sign-in.sql)
with writers stopped after testing a restorable backup. The script is one-time and
transactional. Offline tests exercise both scripts and stale completion against the real
repository over PostgreSQL, plus the memory implementation.

`20261014020000_computer_sign_in_idle` adds `lastInputAt` and `remindedAt` (timestamps only).
Existing holds get `lastInputAt = startedAt`. Without migration history:
`pnpm --filter @hush/db exec prisma db execute --file prisma/upgrades/computer-sign-in-idle.sql`,
then `pnpm db:generate`.
