-- Run once with application writers stopped, after testing a restorable backup.
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "Bot"
  ADD COLUMN "templateId" TEXT,
  ADD COLUMN "templateSpaceId" TEXT,
  ADD COLUMN "templateSetup" TEXT;
ALTER TABLE "Bot" ADD CONSTRAINT "Bot_template_fields_check" CHECK (
  ("templateId" IS NULL AND "templateSpaceId" IS NULL AND "templateSetup" IS NULL)
  OR ("templateId" IS NOT NULL AND "templateId" = 'cmo' AND "templateSpaceId" IS NOT NULL
    AND "templateSetup" IS NOT NULL AND "templateSetup" IN ('pending', 'ready'))
);
COMMIT;
