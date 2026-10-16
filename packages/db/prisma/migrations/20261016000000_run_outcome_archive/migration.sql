-- Stage 1: how a run concluded beside how it ended, when its owner asked it to stop,
-- and when a task session was archived. Older rows carry none; codes and moments only.
ALTER TABLE "Run" ADD COLUMN "outcome" TEXT,
ADD COLUMN "reason" TEXT,
ADD COLUMN "stopRequestedAt" TIMESTAMP(3);
ALTER TABLE "Bot" ADD COLUMN "archivedAt" TIMESTAMP(3);
