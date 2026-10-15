-- Reply threads reuse the independently runnable bot-session identity.
ALTER TABLE "Bot"
  ADD COLUMN "threadSourceBotId" TEXT,
  ADD COLUMN "threadSourceMessageId" TEXT;
