CREATE TABLE "Channel" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "teamId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "nameKey" TEXT NOT NULL,
  "visibility" TEXT NOT NULL CHECK ("visibility" IN ('public', 'private')),
  "createdByMemberId" TEXT NOT NULL,
  "memberIds" TEXT[] NOT NULL,
  "botIds" TEXT[] NOT NULL,
  "nextMessageSeq" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Channel_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Channel_teamId_nameKey_key" ON "Channel"("teamId", "nameKey");
CREATE INDEX "Channel_teamId_createdAt_idx" ON "Channel"("teamId", "createdAt");

CREATE TABLE "ChannelMessage" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "channelId" TEXT NOT NULL,
  "seq" INTEGER NOT NULL,
  "authorMemberId" TEXT NOT NULL,
  "clientNonce" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ChannelMessage_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ChannelMessage_channelId_seq_key" ON "ChannelMessage"("channelId", "seq");
CREATE UNIQUE INDEX "ChannelMessage_channelId_authorMemberId_clientNonce_key" ON "ChannelMessage"("channelId", "authorMemberId", "clientNonce");
