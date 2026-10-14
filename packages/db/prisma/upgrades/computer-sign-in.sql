BEGIN;
SET LOCAL lock_timeout = '10s';
-- A durable owner-wide hold. No credentials, page contents, account labels or external URLs.
CREATE TABLE "ComputerSignIn" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "botId" TEXT NOT NULL,
  "appId" TEXT NOT NULL,
  "requestBlockId" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ComputerSignIn_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ComputerSignIn_appId_check" CHECK (length("appId") BETWEEN 1 AND 64),
  CONSTRAINT "ComputerSignIn_requestBlockId_check" CHECK ("requestBlockId" IS NULL OR length("requestBlockId") BETWEEN 1 AND 64)
);
CREATE UNIQUE INDEX "ComputerSignIn_userId_key" ON "ComputerSignIn"("userId");
CREATE INDEX "ComputerSignIn_botId_idx" ON "ComputerSignIn"("botId");
ALTER TABLE "ComputerSignIn" ADD CONSTRAINT "ComputerSignIn_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ComputerSignIn" ADD CONSTRAINT "ComputerSignIn_botId_fkey" FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
COMMIT;
