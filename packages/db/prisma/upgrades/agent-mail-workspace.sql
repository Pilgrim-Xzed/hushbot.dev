-- Select one existing mailbox per workspace. This does not delete provider inboxes
-- or messages; other inboxes remain selectable through the provider's pod listing.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE "AgentMailBinding", "User", "Bot" IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "AgentMailBinding" m
    LEFT JOIN "User" u ON u."id" = m."workspaceId"
    LEFT JOIN "Bot" b ON b."id" = m."botId"
    WHERE u."id" IS NULL OR b."id" IS NULL OR b."userId" <> m."workspaceId"
      OR b."parentBotId" IS NOT NULL OR m."mailboxId" !~ '^[a-f0-9]{64}$'
  ) THEN
    RAISE EXCEPTION 'Workspace mailbox upgrade requires valid owned parent-bot bindings';
  END IF;
END $$;

-- Old per-bot selections are deliberately consolidated. Preserve the first
-- selection by stable opaque bot id, independently of physical insertion order.
DELETE FROM "AgentMailBinding" m
USING (
  SELECT "botId", ROW_NUMBER() OVER (
    PARTITION BY "workspaceId" ORDER BY "botId" COLLATE "C", "mailboxId" COLLATE "C"
  ) AS position FROM "AgentMailBinding"
) ranked
WHERE m."botId" = ranked."botId" AND ranked.position > 1;

ALTER TABLE "AgentMailBinding" DROP CONSTRAINT "AgentMailBinding_botId_fkey";
ALTER TABLE "AgentMailBinding" DROP CONSTRAINT "AgentMailBinding_pkey";
DROP INDEX "AgentMailBinding_workspaceId_mailboxId_key";
ALTER TABLE "AgentMailBinding" DROP COLUMN "botId";
ALTER TABLE "AgentMailBinding" ADD CONSTRAINT "AgentMailBinding_pkey" PRIMARY KEY ("workspaceId");
COMMIT;
