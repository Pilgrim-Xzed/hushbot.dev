-- Existing bots remain ordinary bots. Template spaces are reserved before setup,
-- so the opaque link intentionally has no foreign key to Space.
ALTER TABLE "Bot"
  ADD COLUMN "templateId" TEXT,
  ADD COLUMN "templateSpaceId" TEXT,
  ADD COLUMN "templateSetup" TEXT;

ALTER TABLE "Bot" ADD CONSTRAINT "Bot_template_fields_check" CHECK (
  ("templateId" IS NULL AND "templateSpaceId" IS NULL AND "templateSetup" IS NULL)
  OR ("templateId" IS NOT NULL AND "templateId" = 'cmo' AND "templateSpaceId" IS NOT NULL
    AND "templateSetup" IS NOT NULL AND "templateSetup" IN ('pending', 'ready'))
);
