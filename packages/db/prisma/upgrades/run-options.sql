BEGIN;
SET LOCAL lock_timeout = '10s';
-- How a run's sender asked for the reply (client capabilities, model, effort, approval):
-- written once with the run, so one that waits its turn starts as it was sent.
ALTER TABLE "Run" ADD COLUMN "options" JSONB;
COMMIT;
