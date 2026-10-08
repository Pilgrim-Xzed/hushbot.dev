-- Additive upgrade: existing bots and their conversations remain root sessions.
-- Run once with application writers stopped, after testing a restorable backup.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE "Bot"
  ADD COLUMN "parentBotId" TEXT,
  ADD COLUMN "task" TEXT;

ALTER TABLE "Bot"
  ADD CONSTRAINT "Bot_parentBotId_fkey"
  FOREIGN KEY ("parentBotId") REFERENCES "Bot"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "Bot_parentBotId_idx" ON "Bot"("parentBotId");
COMMIT;
