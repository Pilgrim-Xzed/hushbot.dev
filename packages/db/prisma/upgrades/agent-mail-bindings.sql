-- Stores opaque assignment claims only, with uniqueness enforced across API replicas.
BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE TABLE "AgentMailBinding" (
  "botId" TEXT NOT NULL PRIMARY KEY,
  "workspaceId" TEXT NOT NULL,
  "mailboxId" TEXT NOT NULL CHECK ("mailboxId" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "AgentMailBinding_botId_fkey" FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AgentMailBinding_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AgentMailBinding_workspaceId_mailboxId_key" ON "AgentMailBinding"("workspaceId", "mailboxId");
COMMIT;
