-- Existing messages keep no count; replies written from now on record one.
ALTER TABLE "Message" ADD COLUMN "contextTokens" INTEGER;

ALTER TABLE "Message" ADD CONSTRAINT "Message_contextTokens_check" CHECK (
  "contextTokens" IS NULL OR "contextTokens" >= 0
);
