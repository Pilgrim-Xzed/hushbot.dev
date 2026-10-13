-- The CMO bot's work ledger, per-run metering and template-owned schedule slots.
-- Existing runs keep no counts; existing schedules stay the owner's own.
ALTER TABLE "Run"
  ADD COLUMN "steps" INTEGER,
  ADD COLUMN "tokens" INTEGER;

ALTER TABLE "Run" ADD CONSTRAINT "Run_metering_check" CHECK (
  ("steps" IS NULL OR "steps" >= 0) AND ("tokens" IS NULL OR "tokens" >= 0)
);

ALTER TABLE "Schedule"
  ADD COLUMN "slot" TEXT,
  ADD COLUMN "model" TEXT;

-- CreateTable
CREATE TABLE "MarketingItem" (
    "id" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "pageId" TEXT,
    "revision" INTEGER,
    "bodyHash" TEXT NOT NULL,
    "blockId" TEXT,
    "rule" TEXT,
    "scheduledFor" TIMESTAMP(3),
    "remoteId" TEXT,
    "url" TEXT,
    "publishedAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "checks" JSONB NOT NULL DEFAULT '[]',
    "metrics" JSONB NOT NULL DEFAULT '[]',
    "estimateCents" INTEGER,
    "chargedCents" INTEGER,
    "version" INTEGER NOT NULL,
    "nextCheckAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketingItem_pkey" PRIMARY KEY ("id")
);

-- The one URL is the owner's own site; no other channel may carry one.
ALTER TABLE "MarketingItem" ADD CONSTRAINT "MarketingItem_url_check" CHECK (
  "url" IS NULL OR "channel" IN ('site', 'cms')
);

ALTER TABLE "MarketingItem" ADD CONSTRAINT "MarketingItem_bodyHash_check" CHECK (
  "bodyHash" ~ '^[0-9a-f]{64}$'
);

ALTER TABLE "MarketingItem" ADD CONSTRAINT "MarketingItem_counts_check" CHECK (
  "version" >= 1
  AND ("revision" IS NULL OR "revision" >= 1)
  AND ("estimateCents" IS NULL OR "estimateCents" >= 0)
  AND ("chargedCents" IS NULL OR "chargedCents" >= 0)
);

ALTER TABLE "MarketingItem" ADD CONSTRAINT "MarketingItem_samples_check" CHECK (
  jsonb_typeof("checks") = 'array' AND jsonb_array_length("checks") <= 10
  AND jsonb_typeof("metrics") = 'array' AND jsonb_array_length("metrics") <= 10
);

-- CreateIndex
CREATE INDEX "MarketingItem_botId_status_idx" ON "MarketingItem"("botId", "status");

-- CreateIndex
CREATE INDEX "MarketingItem_botId_createdAt_idx" ON "MarketingItem"("botId", "createdAt");

-- CreateIndex
CREATE INDEX "MarketingItem_nextCheckAt_idx" ON "MarketingItem"("nextCheckAt");

-- AddForeignKey
ALTER TABLE "MarketingItem" ADD CONSTRAINT "MarketingItem_botId_fkey" FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
