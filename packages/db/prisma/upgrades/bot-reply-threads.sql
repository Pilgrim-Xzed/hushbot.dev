-- Additive upgrade: existing bots, task sessions and messages remain unchanged.
-- Run once with application writers stopped, after testing a restorable backup.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE "Bot"
  ADD COLUMN "threadSourceBotId" TEXT,
  ADD COLUMN "threadSourceMessageId" TEXT;

COMMIT;
