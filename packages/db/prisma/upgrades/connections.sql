-- Run once with application writers stopped, after testing a restorable backup.
-- Adds connections (ids and status only; tokens live as ciphertext in Secret),
-- standing grants, and the destination and failure of a ledger item.
-- Existing items carry neither; no row of any other table changes.
BEGIN;
SET LOCAL lock_timeout = '10s';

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

CREATE TABLE "Connection" (
  "id" TEXT NOT NULL PRIMARY KEY,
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
  CONSTRAINT "Connection_botId_fkey" FOREIGN KEY ("botId")
    REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Connection_userId_fkey" FOREIGN KEY ("userId")
    REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  -- The row names vault records only: a revoked connection holds none, a
  -- connected one exactly one. Scopes are a short list; the state hash is
  -- sha256 hex and single-use.
  CONSTRAINT "Connection_status_check" CHECK (
    ("status" = 'revoked') = ("revokedAt" IS NOT NULL)
    AND ("status" <> 'revoked' OR "secretId" IS NULL)
    AND ("status" <> 'connected' OR "secretId" IS NOT NULL)
  ),
  CONSTRAINT "Connection_lists_check" CHECK (
    jsonb_typeof("scopes") = 'array' AND jsonb_array_length("scopes") <= 20
    AND jsonb_typeof("destinations") = 'array'
  ),
  CONSTRAINT "Connection_stateHash_check" CHECK (
    "stateHash" IS NULL OR "stateHash" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "Connection_version_check" CHECK ("version" >= 1)
);
CREATE UNIQUE INDEX "Connection_secretId_key" ON "Connection"("secretId");
CREATE UNIQUE INDEX "Connection_pkceVerifierSecretId_key" ON "Connection"("pkceVerifierSecretId");
CREATE UNIQUE INDEX "Connection_stateHash_key" ON "Connection"("stateHash");
CREATE INDEX "Connection_botId_idx" ON "Connection"("botId");
CREATE INDEX "Connection_userId_idx" ON "Connection"("userId");

CREATE TABLE "Secret" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "keyId" TEXT NOT NULL,
  "ciphertext" BYTEA NOT NULL,
  "nonce" BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL,
  -- AES-256-GCM: a 96-bit nonce per record, under a named key, never empty.
  CONSTRAINT "Secret_envelope_check" CHECK (
    octet_length("nonce") = 12 AND octet_length("ciphertext") > 0 AND "keyId" <> ''
  )
);

CREATE TABLE "StandingGrant" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "botId" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "destinationId" TEXT NOT NULL,
  "cap" INTEGER NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "StandingGrant_botId_fkey" FOREIGN KEY ("botId")
    REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  -- Drafts or pull requests only, at most fifty a day, for at most thirty days.
  CONSTRAINT "StandingGrant_scope_check" CHECK ("scope" IN ('cms_drafts', 'repo_prs')),
  CONSTRAINT "StandingGrant_destinationId_check" CHECK (
    "destinationId" ~ '^[^:]+:.+$' AND char_length("destinationId") <= 120
  ),
  CONSTRAINT "StandingGrant_bounds_check" CHECK (
    "cap" BETWEEN 1 AND 50
    AND "expiresAt" > "createdAt"
    AND "expiresAt" <= "createdAt" + INTERVAL '30 days'
  )
);
CREATE INDEX "StandingGrant_botId_createdAt_idx" ON "StandingGrant"("botId", "createdAt");
CREATE INDEX "StandingGrant_botId_destinationId_idx" ON "StandingGrant"("botId", "destinationId");
COMMIT;
