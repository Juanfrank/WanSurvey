-- Case deadlines with a starting point (assignment, when the case was added, a project date or a
-- fixed deadline), business days, holidays and the end of the day (fieldwork.caseExpiry). The
-- deadline of each open case is computed by the application (time zones and business days are
-- not SQL Server's strength) and kept here, so the expiry job, the "due on" of the lists and the
-- "Due in 48 h" filter read one value through an index.
--   due_at          when the case is due; NULL: it has no deadline.
--   due_anchor      the instant due_at was counted from (assignment, addition or reopening), and
--   due_rule        a fingerprint of the rule and time zone it was computed with: either one
--                   differing from the case and project as they are now means "compute again".
--   due_restart_at  when the case was last reopened: its period counts from then.
ALTER TABLE dbo.cases ADD
  due_at datetimeoffset(3) NULL,
  due_anchor datetimeoffset(3) NULL,
  due_rule nvarchar(64) NULL,
  due_restart_at datetimeoffset(3) NULL;
--> statement-breakpoint
CREATE INDEX cases_due_idx ON dbo.cases (project_id, due_at) INCLUDE (status);
--> statement-breakpoint
-- Open cases never computed, or computed with another rule: found before a list is read.
CREATE INDEX cases_due_rule_idx ON dbo.cases (project_id, due_rule)
  WHERE status IN (N'fresh', N'assigned', N'in_progress');
--> statement-breakpoint
-- Projects set up before this had only "hours (or days) from the assignment": their deadlines
-- are the same instants as before. due_rule stays NULL, so the application checks them once more
-- when it starts (and finds the same value); until then the expiry job already has them.
UPDATE c SET due_at = DATEADD(hour, h.hours, c.assigned_at)
FROM dbo.cases c
CROSS APPLY (
  SELECT COALESCE(
    TRY_CAST(JSON_VALUE(p.settings, '$.fieldwork.caseExpiryHours') AS int),
    24 * TRY_CAST(JSON_VALUE(p.settings, '$.fieldwork.caseExpiryDays') AS int)) AS hours
  FROM dbo.projects p WHERE p.id = c.project_id) h
WHERE c.status IN (N'assigned', N'in_progress') AND c.assigned_at IS NOT NULL
  AND h.hours IS NOT NULL;
