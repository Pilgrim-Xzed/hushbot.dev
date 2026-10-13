-- Run once with application writers stopped, after testing a restorable backup.
-- Adds the owner's Feed approval, the grant an item went out under, the body
-- the bot first proposed, and a Reddit item's community and the thread it
-- answers (an id, never its text), and a count of deliveries that broke before
-- reaching the provider. Card-less api items name the standing grant that
-- covered them, and approved or delivering api items are due for the ledger
-- scan; no other row changes.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE "MarketingItem"
  ADD COLUMN "grantId" TEXT,
  ADD COLUMN "approvedAt" TIMESTAMP(3),
  ADD COLUMN "proposedHash" TEXT,
  ADD COLUMN "community" TEXT,
  ADD COLUMN "inReplyTo" TEXT,
  ADD COLUMN "deliveryAttempts" INTEGER;
ALTER TABLE "MarketingItem" ADD CONSTRAINT "MarketingItem_proposedHash_check" CHECK (
  "proposedHash" IS NULL OR "proposedHash" ~ '^[0-9a-f]{64}$'
);
-- Only a Reddit item names a public community, or the thread or comment it answers by id.
ALTER TABLE "MarketingItem" ADD CONSTRAINT "MarketingItem_reddit_check" CHECK (
  ("community" IS NULL OR ("channel" = 'reddit' AND "community" ~ '^r/[A-Za-z0-9_]{2,21}$'))
  AND (
    "inReplyTo" IS NULL
    OR ("channel" = 'reddit' AND "inReplyTo" ~ '^[a-z0-9]{1,16}(/[a-z0-9]{1,16})?$')
  )
);
-- Deliveries in a row that broke before the provider was called: a small count, the third fails the item.
ALTER TABLE "MarketingItem" ADD CONSTRAINT "MarketingItem_deliveryAttempts_check" CHECK (
  "deliveryAttempts" IS NULL OR "deliveryAttempts" BETWEEN 1 AND 3
);

-- Until now a card-less api item was a grant's by definition; name the grant:
-- the newest one the bot held at that destination when the item was made.
UPDATE "MarketingItem" mi SET "grantId" = (
  SELECT sg."id" FROM "StandingGrant" sg
  WHERE sg."botId" = mi."botId" AND sg."destinationId" = mi."destinationId"
    AND sg."createdAt" <= mi."createdAt"
  ORDER BY sg."createdAt" DESC, sg."id" DESC
  LIMIT 1
)
WHERE mi."path" = 'api' AND mi."blockId" IS NULL AND mi."destinationId" IS NOT NULL;

-- The ledger scan also picks up an approved api item whose delivery a restarted queue
-- forgot, and one a crash left delivering: "nextCheckAt" is when the scan next reads an
-- item, for an approved one at "scheduledFor" or ten minutes after its last write, for a
-- delivering one an hour after its last write (when it is presumed dead and retried under
-- the same idempotency key). Only an item with a destination can be delivered (core's
-- nextMarketingScanAt), so only those are due.
UPDATE "MarketingItem" SET "nextCheckAt" = CASE "status"
    WHEN 'authorized' THEN COALESCE("scheduledFor", "updatedAt" + INTERVAL '10 minutes')
    ELSE "updatedAt" + INTERVAL '60 minutes'
  END
WHERE "status" IN ('authorized', 'delivering') AND "path" = 'api' AND "destinationId" IS NOT NULL;

CREATE INDEX "MarketingItem_grantId_createdAt_idx" ON "MarketingItem"("grantId", "createdAt");
COMMIT;
