BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE "SeoBinding" (
  "botId" TEXT PRIMARY KEY REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" TEXT NOT NULL,
  "version" INTEGER NOT NULL CHECK ("version" > 0),
  "data" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "SeoChange" (
  "id" TEXT PRIMARY KEY,
  "botId" TEXT NOT NULL REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" TEXT NOT NULL,
  "status" TEXT NOT NULL CHECK ("status" IN ('prepared','pr_open','merged','deployed','verified','stale','blocked')),
  "version" INTEGER NOT NULL CHECK ("version" > 0),
  "data" JSONB NOT NULL,
  "autopilotReservedAt" TIMESTAMP(3),
  "deliveryPending" BOOLEAN NOT NULL DEFAULT false,
  "nextAttemptAt" TIMESTAMP(3),
  "lastCheckedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "SeoChange_botId_createdAt_idx" ON "SeoChange"("botId", "createdAt");
CREATE INDEX "SeoChange_status_lastCheckedAt_idx" ON "SeoChange"("status", "lastCheckedAt");
CREATE INDEX "SeoChange_botId_autopilotReservedAt_idx" ON "SeoChange"("botId", "autopilotReservedAt");

CREATE INDEX "SeoChange_deliveryPending_nextAttemptAt_idx" ON "SeoChange"("deliveryPending", "nextAttemptAt");

COMMIT;
