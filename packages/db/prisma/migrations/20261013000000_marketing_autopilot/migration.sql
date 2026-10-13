-- Autopilot: a standing grant may also be a mandate (x_posts, cms_publish) under
-- which X posts and live articles go out on their own after a hold the owner can
-- stop. A mandate carries its hold, its gap, X's fee limit in millicents, the
-- consent version the owner allowed, and a breaker's pause. Items gain why a
-- proposal waits for the owner, when the owner stopped or took one down, what
-- sending it cost in millicents, and the ids of an X thread's replies. One
-- settings row per bot holds the bot-wide pause, quiet hours and the AI line.
-- Existing grants, items and bots carry none of these; no row changes.

-- Two card scopes, as before, and the two autopilot scopes.
ALTER TABLE "StandingGrant" DROP CONSTRAINT "StandingGrant_scope_check";
ALTER TABLE "StandingGrant" ADD CONSTRAINT "StandingGrant_scope_check" CHECK (
  "scope" IN ('cms_drafts', 'repo_prs', 'x_posts', 'cms_publish')
);

-- AlterTable
ALTER TABLE "StandingGrant"
  ADD COLUMN "holdMinutes" INTEGER,
  ADD COLUMN "minGapMinutes" INTEGER,
  ADD COLUMN "feeCapMillicents" INTEGER,
  ADD COLUMN "pausedAt" TIMESTAMP(3),
  ADD COLUMN "pauseReason" TEXT,
  ADD COLUMN "consentVersion" INTEGER;

-- Card grants carry none of the autopilot fields; a mandate carries all it needs
-- (a missing one fails the check rather than passing as unknown), and a fee
-- limit exactly when it covers X.
ALTER TABLE "StandingGrant" ADD CONSTRAINT "StandingGrant_autopilot_check" CHECK (
  (
    "scope" IN ('cms_drafts', 'repo_prs')
    AND "holdMinutes" IS NULL AND "minGapMinutes" IS NULL AND "feeCapMillicents" IS NULL
    AND "consentVersion" IS NULL AND "pausedAt" IS NULL AND "pauseReason" IS NULL
  )
  OR (
    "scope" IN ('x_posts', 'cms_publish')
    AND "holdMinutes" IS NOT NULL AND "holdMinutes" BETWEEN 0 AND 10080
    AND "minGapMinutes" IS NOT NULL AND "minGapMinutes" BETWEEN 0 AND 10080
    AND "consentVersion" IS NOT NULL AND "consentVersion" >= 1
    AND (("scope" = 'x_posts') = ("feeCapMillicents" IS NOT NULL))
    AND ("feeCapMillicents" IS NULL OR "feeCapMillicents" >= 0)
  )
);

-- Why a breaker paused a mandate, or "stops" when three Stops ended it: one fixed code.
ALTER TABLE "StandingGrant" ADD CONSTRAINT "StandingGrant_pauseReason_check" CHECK (
  "pauseReason" IS NULL
  OR "pauseReason" IN ('removed', 'reconnect', 'rate_limit', 'refused', 'failures', 'spend', 'stops')
);

-- AlterTable
ALTER TABLE "MarketingItem"
  ADD COLUMN "needs" TEXT,
  ADD COLUMN "stoppedAt" TIMESTAMP(3),
  ADD COLUMN "takenDownAt" TIMESTAMP(3),
  ADD COLUMN "chargedMillicents" INTEGER,
  ADD COLUMN "remoteParts" JSONB;

-- A hold code only while the item is proposed, and only one of the item codes.
ALTER TABLE "MarketingItem" ADD CONSTRAINT "MarketingItem_needs_check" CHECK (
  "needs" IS NULL
  OR (
    "status" = 'proposed'
    AND "needs" IN ('first_post', 'sensitive', 'check', 'budget', 'paused', 'missed', 'stopped')
  )
);

-- A charge is never negative; an X thread's reply ids are a short list, on X only.
ALTER TABLE "MarketingItem" ADD CONSTRAINT "MarketingItem_autopilot_check" CHECK (
  ("chargedMillicents" IS NULL OR "chargedMillicents" >= 0)
  AND (
    "remoteParts" IS NULL
    OR (
      "channel" = 'x' AND jsonb_typeof("remoteParts") = 'array'
      AND jsonb_array_length("remoteParts") <= 5
    )
  )
);

-- CreateTable
CREATE TABLE "MarketingAutopilot" (
    "botId" TEXT NOT NULL,
    "pausedAt" TIMESTAMP(3),
    "quietFrom" INTEGER NOT NULL DEFAULT 1260,
    "quietTo" INTEGER NOT NULL DEFAULT 480,
    "discloseAi" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketingAutopilot_pkey" PRIMARY KEY ("botId")
);

-- Quiet hours are minutes of the local day.
ALTER TABLE "MarketingAutopilot" ADD CONSTRAINT "MarketingAutopilot_quiet_check" CHECK (
  "quietFrom" BETWEEN 0 AND 1439 AND "quietTo" BETWEEN 0 AND 1439
);

-- AddForeignKey
ALTER TABLE "MarketingAutopilot" ADD CONSTRAINT "MarketingAutopilot_botId_fkey" FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
