-- Exports not built yet (queued or running), by organisation, requester and project: each export
-- request counts them (at most 2 per person and project, 10 per organisation) without reading the
-- organisation's past exports.
CREATE INDEX exports_pending_idx ON exports (tenant_id, requested_by, project_id)
  WHERE status IN ('queued', 'running');
