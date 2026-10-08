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
