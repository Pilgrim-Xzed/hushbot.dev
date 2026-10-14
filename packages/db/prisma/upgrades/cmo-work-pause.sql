BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "MarketingAutopilot" ADD COLUMN "workPausedAt" TIMESTAMP(3);
COMMIT;
