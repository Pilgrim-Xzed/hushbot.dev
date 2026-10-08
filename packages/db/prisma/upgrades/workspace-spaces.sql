-- Run once against the legacy bot-scoped schema, with API/workers stopped.
-- Back up first and test on a copy. See packages/db/README.md for deployment.
-- This is a reviewed data upgrade, not a generated Prisma migration history.
BEGIN;

SET LOCAL lock_timeout = '10s';
LOCK TABLE "Team", "Bot", "Space", "Page" IN ACCESS EXCLUSIVE MODE;

-- Fail closed rather than assign documents to a different workspace or discard
-- them. Error messages contain no identifiers, credentials, or document content.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "Space" AS space
    LEFT JOIN "Bot" AS bot ON bot."id" = space."botId"
    LEFT JOIN "Team" AS team ON team."ownerId" = bot."userId"
    WHERE team."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Workspace spaces upgrade requires an owned team for every legacy space';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "Page" AS page
    LEFT JOIN "Space" AS space ON space."id" = page."spaceId"
    WHERE space."id" IS NULL OR page."botId" IS DISTINCT FROM space."botId"
  ) THEN
    RAISE EXCEPTION 'Workspace spaces upgrade requires consistent legacy page ownership';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "Page" AS page
    LEFT JOIN "Page" AS parent ON parent."id" = page."parentId"
    WHERE page."parentId" IS NOT NULL
      AND (parent."id" IS NULL OR parent."spaceId" IS DISTINCT FROM page."spaceId")
  ) THEN
    RAISE EXCEPTION 'Workspace spaces upgrade requires parents within the same space';
  END IF;
END $$;

ALTER TABLE "Space" ADD COLUMN "teamId" TEXT;
ALTER TABLE "Page" ADD COLUMN "teamId" TEXT;

UPDATE "Space" AS space
SET "teamId" = team."id"
FROM "Bot" AS bot
JOIN "Team" AS team ON team."ownerId" = bot."userId"
WHERE bot."id" = space."botId";

UPDATE "Page" AS page
SET "teamId" = space."teamId"
FROM "Space" AS space
WHERE space."id" = page."spaceId";

ALTER TABLE "Space" ALTER COLUMN "teamId" SET NOT NULL;
ALTER TABLE "Page" ALTER COLUMN "teamId" SET NOT NULL;

ALTER TABLE "Space" ADD CONSTRAINT "Space_teamId_fkey"
  FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Page" ADD CONSTRAINT "Page_teamId_fkey"
  FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "Space_teamId_createdAt_idx" ON "Space"("teamId", "createdAt");
CREATE INDEX "Page_teamId_updatedAt_idx" ON "Page"("teamId", "updatedAt");

ALTER TABLE "Space" DROP CONSTRAINT "Space_botId_fkey";
ALTER TABLE "Page" DROP CONSTRAINT "Page_botId_fkey";
DROP INDEX "Space_botId_createdAt_idx";
DROP INDEX "Page_botId_updatedAt_idx";
ALTER TABLE "Space" DROP COLUMN "botId";
ALTER TABLE "Page" DROP COLUMN "botId";

-- Existing space/page ids, page trees, sibling positions, revisions, timestamps,
-- authors and content are unchanged. Bot deletion can no longer cascade here.
COMMIT;
