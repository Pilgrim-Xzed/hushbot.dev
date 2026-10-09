-- A bot's browser can leave through its owner's Mac: one grant per bot, keyed on an opaque device id.
-- CreateTable
CREATE TABLE "EgressGrant" (
    "botId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "EgressGrant_pkey" PRIMARY KEY ("botId")
);

-- CreateIndex
CREATE UNIQUE INDEX "EgressGrant_linkId_key" ON "EgressGrant"("linkId");

-- AddForeignKey
ALTER TABLE "EgressGrant" ADD CONSTRAINT "EgressGrant_botId_fkey" FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
