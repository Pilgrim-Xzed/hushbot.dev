-- Preserve channel publishing pauses and individual schedules when all CMO work is paused.
ALTER TABLE "MarketingAutopilot" ADD COLUMN "workPausedAt" TIMESTAMP(3);
