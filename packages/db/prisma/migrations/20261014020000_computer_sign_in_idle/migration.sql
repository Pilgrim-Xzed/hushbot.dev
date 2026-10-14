-- Idle tracking for the owner-wide hold: timestamps of owner input only, never its content.
ALTER TABLE "ComputerSignIn" ADD COLUMN "lastInputAt" TIMESTAMP(3);
UPDATE "ComputerSignIn" SET "lastInputAt" = "startedAt";
ALTER TABLE "ComputerSignIn" ALTER COLUMN "lastInputAt" SET NOT NULL;
ALTER TABLE "ComputerSignIn" ADD COLUMN "remindedAt" TIMESTAMP(3);
