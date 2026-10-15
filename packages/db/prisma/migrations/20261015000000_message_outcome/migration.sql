-- A silent scheduled occurrence records why on its instruction and its reply; older rows have none.
ALTER TABLE "Message" ADD COLUMN "outcome" TEXT;
