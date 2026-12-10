-- When what the analysis reads besides the interviews last changed for a project: the cases'
-- weights and inclusion probabilities, the frame units' strata, the sample (written by sampling).
-- The analysis cache compares it with what it holds; before this a new weighting was not seen
-- until the next interview changed. A table of its own, not a column of projects, so that
-- sampling, which writes cases first, never waits on the project's row in the other order.
CREATE TABLE analysis_inputs (
  tenant_id uniqueidentifier NOT NULL CONSTRAINT analysis_inputs_tenant_fk FOREIGN KEY REFERENCES tenants (id),
  project_id uniqueidentifier NOT NULL CONSTRAINT analysis_inputs_project_fk FOREIGN KEY REFERENCES projects (id),
  changed_at datetimeoffset(3) NOT NULL CONSTRAINT analysis_inputs_changed_df DEFAULT SYSDATETIMEOFFSET(),
  CONSTRAINT analysis_inputs_pk PRIMARY KEY (project_id)
);
--> statement-breakpoint
CREATE SECURITY POLICY rls.analysis_inputs_isolation
  ADD FILTER PREDICATE rls.tenant_predicate(tenant_id) ON dbo.analysis_inputs,
  ADD BLOCK PREDICATE rls.tenant_predicate(tenant_id) ON dbo.analysis_inputs AFTER INSERT,
  ADD BLOCK PREDICATE rls.tenant_predicate(tenant_id) ON dbo.analysis_inputs AFTER UPDATE
  WITH (STATE = ON, SCHEMABINDING = ON);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON dbo.analysis_inputs TO wansurvey_app;
--> statement-breakpoint
-- The last run of each scheduled job of the installation (inline mode, without Redis), written
-- under the job's application lock. A process that starts after a run's time went by while none
-- was running (a restart, a deploy) runs it then, once, instead of waiting for the next time.
-- Names of jobs only: nothing of any organisation.
CREATE TABLE job_schedule_runs (
  name nvarchar(100) NOT NULL CONSTRAINT job_schedule_runs_pk PRIMARY KEY,
  last_run_at datetimeoffset(3) NOT NULL
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON dbo.job_schedule_runs TO wansurvey_app;
