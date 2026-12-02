-- Devices marked lost or revoked (security audit M10): an administrator or a project's
-- supervisor marks an interviewer's device (the id the browser made for that person) as lost.
-- The device asks at start and on each sync; once it learns it is revoked it deletes what it
-- keeps for offline work and signs out. The server also refuses anything that device sends.
--   user_id     whose device it is (the person signed in on it).
--   revoked_by  who marked it, and revoked_at when (also in the audit log).
--   wiped_at    when the device said it had deleted its data; NULL: not heard from since.
CREATE TABLE device_revocations (
  tenant_id uniqueidentifier NOT NULL CONSTRAINT device_revocations_tenant_fk FOREIGN KEY REFERENCES tenants (id),
  device_id nvarchar(200) NOT NULL,
  user_id uniqueidentifier NOT NULL CONSTRAINT device_revocations_user_fk FOREIGN KEY REFERENCES users (id),
  revoked_by uniqueidentifier NOT NULL CONSTRAINT device_revocations_by_fk FOREIGN KEY REFERENCES users (id),
  revoked_at datetimeoffset(3) NOT NULL CONSTRAINT device_revocations_at_df DEFAULT SYSDATETIMEOFFSET(),
  wiped_at datetimeoffset(3) NULL,
  CONSTRAINT device_revocations_pk PRIMARY KEY (tenant_id, device_id)
);
--> statement-breakpoint
CREATE SECURITY POLICY rls.device_revocations_isolation
  ADD FILTER PREDICATE rls.tenant_predicate(tenant_id) ON dbo.device_revocations,
  ADD BLOCK PREDICATE rls.tenant_predicate(tenant_id) ON dbo.device_revocations AFTER INSERT,
  ADD BLOCK PREDICATE rls.tenant_predicate(tenant_id) ON dbo.device_revocations AFTER UPDATE
  WITH (STATE = ON, SCHEMABINDING = ON);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON dbo.device_revocations TO wansurvey_app;
