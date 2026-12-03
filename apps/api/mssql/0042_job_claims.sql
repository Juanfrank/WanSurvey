-- Fenced claims of long background jobs (exports and scanned batches). Each time a worker takes
-- one it writes a new claim_token; while it works it renews heartbeat_at about every minute, and
-- everything it writes afterwards (pages, done, failed, back to the queue) is conditional on the
-- row still holding its token and being 'running'. A job is reclaimed only once its heartbeat
-- (started_at for a claim taken before this) is older than the stuck limit, so a long job whose
-- worker is alive is never taken by a second worker, and a worker whose job was taken from it
-- can no longer write over the new owner's work.
--   claim_token   the current claim (a new GUID each time the job is taken); NULL: never taken.
--   heartbeat_at  when the worker holding the claim last said it was alive.
ALTER TABLE dbo.exports ADD
  claim_token uniqueidentifier NULL,
  heartbeat_at datetimeoffset(3) NULL;
--> statement-breakpoint
ALTER TABLE dbo.papi_scan_batches ADD
  claim_token uniqueidentifier NULL,
  heartbeat_at datetimeoffset(3) NULL;
