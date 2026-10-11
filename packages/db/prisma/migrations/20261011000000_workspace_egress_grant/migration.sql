-- A durable routing choice for every current and future bot owned by this account.
-- Device and link identifiers are opaque; no network address or credential is stored.
CREATE TABLE "WorkspaceEgressGrant" (
    "userId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "WorkspaceEgressGrant_pkey" PRIMARY KEY ("userId")
);

CREATE UNIQUE INDEX "WorkspaceEgressGrant_linkId_key" ON "WorkspaceEgressGrant"("linkId");

ALTER TABLE "WorkspaceEgressGrant" ADD CONSTRAINT "WorkspaceEgressGrant_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
