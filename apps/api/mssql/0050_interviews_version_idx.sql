-- The latest submitted interviews of a questionnaire version, for the review's comparisons at
-- each submission: the median length of the version's completes in a mode (speeding), the time
-- on each question (short pages) and an interviewer's latest interviews (near duplicates) are
-- read from here, a few hundred rows at most, instead of every interview of the organisation.
CREATE INDEX interviews_version_submitted_idx ON interviews (questionnaire_version_id, submitted_at)
  INCLUDE (tenant_id, mode, interviewer_id, status, disposition, entry_pass, active_ms);
