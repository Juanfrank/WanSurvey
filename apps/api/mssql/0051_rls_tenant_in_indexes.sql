-- Row-level security checks every row a query reads against the organisation of the session
-- (rls.tenant_predicate: tenant_id = SESSION_CONTEXT('tenant_id')). An index that does not hold
-- tenant_id makes each row it finds cost a lookup in the table just to read that column, even when
-- the index has everything the query asked for (counting a project's cases by status, the next
-- case of the pool, an interview's events). The busiest indexes of the tables under the policy
-- now carry tenant_id as an included column: their keys, order and filters stay as they were, so
-- every plan that used them still can, and the predicate is answered from the index.
--
-- Each index is rebuilt in place (DROP_EXISTING): it stays usable until the new one replaces it.
-- Where the edition can (Enterprise and Developer, Azure SQL Database, Managed Instance) the
-- rebuild is ONLINE, so the table takes reads and writes meanwhile; on Standard and Express it
-- blocks writes to each table while its indexes are rebuilt: on a large database, migrate at a
-- quiet time.
DECLARE @with nvarchar(100) = N' WITH (DROP_EXISTING = ON'
  + CASE WHEN CAST(SERVERPROPERTY('EngineEdition') AS int) IN (3, 5, 8) THEN N', ONLINE = ON' ELSE N'' END
  + N')';
-- cases: the work lists, the dashboards' counts, the pool and the deadlines.
EXEC (N'CREATE INDEX cases_status_idx ON cases (project_id, status) INCLUDE (tenant_id)' + @with);
EXEC (N'CREATE INDEX cases_questionnaire_idx ON cases (project_id, questionnaire_id, status) INCLUDE (tenant_id)' + @with);
EXEC (N'CREATE INDEX cases_assigned_idx ON cases (project_id, assigned_to) INCLUDE (tenant_id)' + @with);
EXEC (N'CREATE INDEX cases_expiry_idx ON cases (project_id, status, assigned_at) INCLUDE (tenant_id)' + @with);
EXEC (N'CREATE INDEX cases_next_contact_idx ON cases (project_id, next_contact_at) INCLUDE (tenant_id)' + @with);
EXEC (N'CREATE INDEX cases_due_idx ON cases (project_id, due_at) INCLUDE (status, tenant_id)' + @with);
EXEC (N'CREATE UNIQUE INDEX cases_external_uq ON cases (project_id, questionnaire_id, external_id) INCLUDE (tenant_id)' + @with);
EXEC (N'CREATE INDEX cases_pool_idx ON cases (project_id, priority DESC, id) INCLUDE (questionnaire_id, tenant_id)
  WHERE status = ''fresh'' AND assigned_to IS NULL' + @with);
-- What hangs off a case or an interview, read by its parent at every sync, review and export.
EXEC (N'CREATE INDEX interviews_case_idx ON interviews (case_id) INCLUDE (tenant_id)' + @with);
EXEC (N'CREATE INDEX interviews_project_submitted_id_idx ON interviews (project_id, submitted_at, id) INCLUDE (tenant_id)' + @with);
EXEC (N'CREATE INDEX interview_answer_events_at_idx ON interview_answer_events (interview_id, at) INCLUDE (tenant_id)' + @with);
EXEC (N'CREATE INDEX case_events_case_idx ON case_events (case_id, at) INCLUDE (tenant_id)' + @with);
EXEC (N'CREATE INDEX call_attempts_case_idx ON call_attempts (case_id, started_at) INCLUDE (tenant_id)' + @with);
EXEC (N'CREATE INDEX contacts_case_idx ON contacts (case_id) INCLUDE (tenant_id)' + @with);
EXEC (N'CREATE INDEX assignments_project_idx ON assignments (project_id) INCLUDE (tenant_id)' + @with);
EXEC (N'CREATE INDEX frame_units_reserve_idx ON frame_units (project_id, release_order, id) INCLUDE (questionnaire_id, tenant_id)
  WHERE role = ''reserve'' AND released_at IS NULL' + @with);
