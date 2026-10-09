-- Every bot is Confidential: the computer type column and its enum are gone.
ALTER TABLE "Bot" DROP COLUMN "computerType";

DROP TYPE "BotComputerType";
