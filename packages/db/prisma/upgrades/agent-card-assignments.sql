-- Replace legacy single-bot card assignments without changing issuance intents.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE "AgentCardAccount", "AgentCardRecord", "Bot" IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "AgentCardRecord" r
    LEFT JOIN "AgentCardAccount" a ON a."id" = r."accountId"
    LEFT JOIN "Bot" b ON b."id" = r."assignedBotId"
    WHERE r."assignedBotId" IS NOT NULL
      AND (a."id" IS NULL OR b."id" IS NULL OR b."userId" <> a."userId"
        OR b."parentBotId" IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'Card assignment upgrade requires valid owned parent-bot assignments';
  END IF;
END $$;

CREATE TABLE "AgentCardAssignment" (
  "cardRecordId" TEXT NOT NULL,
  "botId" TEXT NOT NULL,
  CONSTRAINT "AgentCardAssignment_pkey" PRIMARY KEY ("cardRecordId", "botId"),
  CONSTRAINT "AgentCardAssignment_cardRecordId_fkey" FOREIGN KEY ("cardRecordId")
    REFERENCES "AgentCardRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AgentCardAssignment_botId_fkey" FOREIGN KEY ("botId")
    REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "AgentCardAssignment_botId_idx" ON "AgentCardAssignment"("botId");

INSERT INTO "AgentCardAssignment" ("cardRecordId", "botId")
SELECT "id", "assignedBotId" FROM "AgentCardRecord" WHERE "assignedBotId" IS NOT NULL;

ALTER TABLE "AgentCardRecord" DROP CONSTRAINT "AgentCardRecord_assignedBotId_fkey";
DROP INDEX "AgentCardRecord_assignedBotId_idx";
ALTER TABLE "AgentCardRecord" DROP COLUMN "assignedBotId";
COMMIT;
