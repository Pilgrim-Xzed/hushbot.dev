-- Connections: the owner's verified sign-ins, their tokens as ciphertext in the
-- vault, and standing grants for card-less drafts. Items name the destination
-- they deliver to and why a delivery failed; existing items carry neither.
-- AlterTable
ALTER TABLE "MarketingItem"
  ADD COLUMN "destinationId" TEXT,
  ADD COLUMN "failure" TEXT;

-- A destination is "<connectionId>:<targetId>"; a failure is one fixed code.
ALTER TABLE "MarketingItem" ADD CONSTRAINT "MarketingItem_destinationId_check" CHECK (
  "destinationId" IS NULL
  OR ("destinationId" ~ '^[^:]+:.+$' AND char_length("destinationId") <= 120)
);

ALTER TABLE "MarketingItem" ADD CONSTRAINT "MarketingItem_failure_check" CHECK (
  "failure" IS NULL OR "failure" IN ('auth', 'rate_limit', 'provider', 'network')
);

-- CreateTable
CREATE TABLE "Connection" (
    "id" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "scopes" JSONB NOT NULL DEFAULT '[]',
    "secretId" TEXT,
    "destinations" JSONB NOT NULL DEFAULT '[]',
    "pkceVerifierSecretId" TEXT,
    "stateHash" TEXT,
    "expiresAt" TIMESTAMP(3),
    "lastVerifiedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Connection_pkey" PRIMARY KEY ("id")
);

-- The row names vault records only: a revoked connection holds none, a
-- connected one exactly one. Scopes are a short list; the state hash is
-- sha256 hex and single-use.
ALTER TABLE "Connection" ADD CONSTRAINT "Connection_status_check" CHECK (
  ("status" = 'revoked') = ("revokedAt" IS NOT NULL)
  AND ("status" <> 'revoked' OR "secretId" IS NULL)
  AND ("status" <> 'connected' OR "secretId" IS NOT NULL)
);

ALTER TABLE "Connection" ADD CONSTRAINT "Connection_lists_check" CHECK (
  jsonb_typeof("scopes") = 'array' AND jsonb_array_length("scopes") <= 20
  AND jsonb_typeof("destinations") = 'array'
);

ALTER TABLE "Connection" ADD CONSTRAINT "Connection_stateHash_check" CHECK (
  "stateHash" IS NULL OR "stateHash" ~ '^[0-9a-f]{64}$'
);

ALTER TABLE "Connection" ADD CONSTRAINT "Connection_version_check" CHECK ("version" >= 1);

-- CreateTable
CREATE TABLE "Secret" (
    "id" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "ciphertext" BYTEA NOT NULL,
    "nonce" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Secret_pkey" PRIMARY KEY ("id")
);

-- AES-256-GCM: a 96-bit nonce per record, under a named key, never empty.
ALTER TABLE "Secret" ADD CONSTRAINT "Secret_envelope_check" CHECK (
  octet_length("nonce") = 12 AND octet_length("ciphertext") > 0 AND "keyId" <> ''
);

-- CreateTable
CREATE TABLE "StandingGrant" (
    "id" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "destinationId" TEXT NOT NULL,
    "cap" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "StandingGrant_pkey" PRIMARY KEY ("id")
);

-- Drafts or pull requests only, at most fifty a day, for at most thirty days.
ALTER TABLE "StandingGrant" ADD CONSTRAINT "StandingGrant_scope_check" CHECK (
  "scope" IN ('cms_drafts', 'repo_prs')
);

ALTER TABLE "StandingGrant" ADD CONSTRAINT "StandingGrant_destinationId_check" CHECK (
  "destinationId" ~ '^[^:]+:.+$' AND char_length("destinationId") <= 120
);

ALTER TABLE "StandingGrant" ADD CONSTRAINT "StandingGrant_bounds_check" CHECK (
  "cap" BETWEEN 1 AND 50
  AND "expiresAt" > "createdAt"
  AND "expiresAt" <= "createdAt" + INTERVAL '30 days'
);

-- CreateIndex
CREATE UNIQUE INDEX "Connection_secretId_key" ON "Connection"("secretId");

-- CreateIndex
CREATE UNIQUE INDEX "Connection_pkceVerifierSecretId_key" ON "Connection"("pkceVerifierSecretId");

-- CreateIndex
CREATE UNIQUE INDEX "Connection_stateHash_key" ON "Connection"("stateHash");

-- CreateIndex
CREATE INDEX "Connection_botId_idx" ON "Connection"("botId");

-- CreateIndex
CREATE INDEX "Connection_userId_idx" ON "Connection"("userId");

-- CreateIndex
CREATE INDEX "StandingGrant_botId_createdAt_idx" ON "StandingGrant"("botId", "createdAt");

-- CreateIndex
CREATE INDEX "StandingGrant_botId_destinationId_idx" ON "StandingGrant"("botId", "destinationId");

-- AddForeignKey
ALTER TABLE "Connection" ADD CONSTRAINT "Connection_botId_fkey" FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Connection" ADD CONSTRAINT "Connection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StandingGrant" ADD CONSTRAINT "StandingGrant_botId_fkey" FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
