BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE "CodingConfig" (
  "botId" TEXT PRIMARY KEY REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" TEXT NOT NULL,
  "version" INTEGER NOT NULL CHECK ("version" > 0),
  "data" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "CodingTask" (
  "id" TEXT PRIMARY KEY,
  "botId" TEXT NOT NULL REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" TEXT NOT NULL,
  "clientNonce" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "inferenceCalls" INTEGER NOT NULL DEFAULT 0 CHECK ("inferenceCalls" >= 0),
  "version" INTEGER NOT NULL CHECK ("version" > 0),
  "data" JSONB NOT NULL,
  "nextAttemptAt" TIMESTAMP(3),
  "leaseUntil" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CodingTask_botId_clientNonce_key" UNIQUE ("botId", "clientNonce")
);
CREATE INDEX "CodingTask_botId_createdAt_idx" ON "CodingTask"("botId", "createdAt");
CREATE INDEX "CodingTask_nextAttemptAt_leaseUntil_idx" ON "CodingTask"("nextAttemptAt", "leaseUntil");

COMMIT;
