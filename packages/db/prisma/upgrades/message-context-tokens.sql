-- Run once with application writers stopped, after testing a restorable backup.
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "Message" ADD COLUMN "contextTokens" INTEGER;
ALTER TABLE "Message" ADD CONSTRAINT "Message_contextTokens_check" CHECK (
  "contextTokens" IS NULL OR "contextTokens" >= 0
);
COMMIT;
