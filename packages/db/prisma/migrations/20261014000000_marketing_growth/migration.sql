-- The growth loop: the autopilot row keeps the plan the latest weekly review set
-- and the review itself, as code-written JSON the pages render; a site fix keeps
-- its change as its card showed it; and one row per bot and day keeps the bot's
-- own site figures (clicks, impressions, sessions) for 120 days: aggregate counts
-- only, never a page, query, URL or visitor. Existing rows carry none of these;
-- no row changes.

-- AlterTable
ALTER TABLE "MarketingAutopilot"
  ADD COLUMN "plan" JSONB,
  ADD COLUMN "review" JSONB;

-- AlterTable
ALTER TABLE "MarketingItem" ADD COLUMN "fix" JSONB;

-- CreateTable
CREATE TABLE "MarketingMeasure" (
    "botId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "clicks" INTEGER,
    "impressions" INTEGER,
    "sessions" INTEGER,

    CONSTRAINT "MarketingMeasure_pkey" PRIMARY KEY ("botId","day")
);

-- A day is a "YYYY-MM-DD" key, so days order as text the way they do in time.
ALTER TABLE "MarketingMeasure" ADD CONSTRAINT "MarketingMeasure_day_check" CHECK (
  "day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
);

-- Counts are never negative; a figure no property reads is NULL, never 0.
ALTER TABLE "MarketingMeasure" ADD CONSTRAINT "MarketingMeasure_counts_check" CHECK (
  "clicks" >= 0 AND "impressions" >= 0 AND "sessions" >= 0
);

-- AddForeignKey
ALTER TABLE "MarketingMeasure" ADD CONSTRAINT "MarketingMeasure_botId_fkey" FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
