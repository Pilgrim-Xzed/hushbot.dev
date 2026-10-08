-- Optional Issuing bindings. No personal information, credentials or card details.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE "AgentCardAccount" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "testMode" BOOLEAN NOT NULL,
  "providerAccountId" TEXT,
  "setupSessionId" TEXT,
  "setupStatus" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AgentCardAccount_userId_fkey" FOREIGN KEY ("userId")
    REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "AgentCardAccount_userId_idx" ON "AgentCardAccount"("userId");
CREATE UNIQUE INDEX "AgentCardAccount_userId_organizationId_testMode_key"
  ON "AgentCardAccount"("userId", "organizationId", "testMode");

CREATE TABLE "AgentCardRecord" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "accountId" TEXT NOT NULL,
  "providerCardId" TEXT,
  "assignedBotId" TEXT,
  "cardType" TEXT,
  "requestHash" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AgentCardRecord_accountId_fkey" FOREIGN KEY ("accountId")
    REFERENCES "AgentCardAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AgentCardRecord_assignedBotId_fkey" FOREIGN KEY ("assignedBotId")
    REFERENCES "Bot"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "AgentCardRecord_accountId_idx" ON "AgentCardRecord"("accountId");
CREATE INDEX "AgentCardRecord_assignedBotId_idx" ON "AgentCardRecord"("assignedBotId");
CREATE UNIQUE INDEX "AgentCardRecord_accountId_providerCardId_key"
  ON "AgentCardRecord"("accountId", "providerCardId");
COMMIT;
