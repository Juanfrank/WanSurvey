-- Geocoding a project's addresses, one run at a time per project, whichever API process runs it
-- (WEB_CONCURRENCY, several instances). Before this the run lived in the memory of the process
-- that started it: a status request served by another process saw none, and a second start
-- there went ahead and sent the same addresses to the geocoder again.
--   run_id        the run that holds the row; its process writes the counters only while it holds.
--   heartbeat_at  moved forward as the run works: a run whose process died stops counting as
--                 running once it is old, and a new one may start.
--   finished_at   NULL while it runs.
CREATE TABLE geocode_jobs (
  tenant_id uniqueidentifier NOT NULL CONSTRAINT geocode_jobs_tenant_fk FOREIGN KEY REFERENCES tenants (id),
  project_id uniqueidentifier NOT NULL CONSTRAINT geocode_jobs_project_fk FOREIGN KEY REFERENCES projects (id),
  run_id uniqueidentifier NOT NULL,
  total int NOT NULL,
  done int NOT NULL CONSTRAINT geocode_jobs_done_df DEFAULT 0,
  found int NOT NULL CONSTRAINT geocode_jobs_found_df DEFAULT 0,
  not_found int NOT NULL CONSTRAINT geocode_jobs_not_found_df DEFAULT 0,
  failed int NOT NULL CONSTRAINT geocode_jobs_failed_df DEFAULT 0,
  error nvarchar(400) NULL,
  started_at datetimeoffset(3) NOT NULL CONSTRAINT geocode_jobs_started_df DEFAULT SYSDATETIMEOFFSET(),
  heartbeat_at datetimeoffset(3) NOT NULL CONSTRAINT geocode_jobs_heartbeat_df DEFAULT SYSDATETIMEOFFSET(),
  finished_at datetimeoffset(3) NULL,
  CONSTRAINT geocode_jobs_pk PRIMARY KEY (tenant_id, project_id)
);
--> statement-breakpoint
CREATE SECURITY POLICY rls.geocode_jobs_isolation
  ADD FILTER PREDICATE rls.tenant_predicate(tenant_id) ON dbo.geocode_jobs,
  ADD BLOCK PREDICATE rls.tenant_predicate(tenant_id) ON dbo.geocode_jobs AFTER INSERT,
  ADD BLOCK PREDICATE rls.tenant_predicate(tenant_id) ON dbo.geocode_jobs AFTER UPDATE
  WITH (STATE = ON, SCHEMABINDING = ON);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON dbo.geocode_jobs TO wansurvey_app;
