-- Rules every bot of an account follows; the action text is user content, never logged.
-- CreateTable
CREATE TABLE "OwnerRule" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "policy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OwnerRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OwnerRule_userId_createdAt_idx" ON "OwnerRule"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "OwnerRule" ADD CONSTRAINT "OwnerRule_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
