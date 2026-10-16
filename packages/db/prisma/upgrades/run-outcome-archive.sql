-- Additive upgrade: existing runs, bots and task sessions remain unchanged.
-- Run once with application writers stopped, after testing a restorable backup.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- How a run concluded beside how it ended, and when its owner asked it to stop: codes and moments only.
ALTER TABLE "Run"
  ADD COLUMN "outcome" TEXT,
  ADD COLUMN "reason" TEXT,
  ADD COLUMN "stopRequestedAt" TIMESTAMP(3);
-- A shelved task session keeps its history and id; existing rows stay open.
ALTER TABLE "Bot" ADD COLUMN "archivedAt" TIMESTAMP(3);

COMMIT;
