-- Idempotency keys of the creation requests (audit I9): a request sent with an Idempotency-Key
-- header is recorded under (organisation, person, key) before it runs, and its answer once it
-- has. The same request sent again with the same key gets that answer back instead of creating
-- a second wave, export, API key, batch of cases...; one with the same key and another body is
-- refused (422), and one sent while the first is still running too (409). Kept a day, then
-- deleted by the hourly sweep.
--   idempotency_key  as the client sent it (a fresh UUID per user action in the web app).
--   fingerprint      SHA-256 (hex) of the method, path with its query, and the JSON body.
--   response         the answer's JSON, sealed (it may hold a secret shown once, such as a new
--                    API key's); NULL while the request is still running.
--   expires_at       when the key is forgotten (a day after it was first used).
CREATE TABLE idempotency_keys (
  tenant_id uniqueidentifier NOT NULL CONSTRAINT idempotency_keys_tenant_fk FOREIGN KEY REFERENCES tenants (id),
  user_id uniqueidentifier NOT NULL CONSTRAINT idempotency_keys_user_fk FOREIGN KEY REFERENCES users (id),
  idempotency_key nvarchar(200) NOT NULL,
  fingerprint varchar(64) NOT NULL,
  response nvarchar(max) NULL,
  created_at datetimeoffset(3) NOT NULL CONSTRAINT idempotency_keys_created_df DEFAULT SYSDATETIMEOFFSET(),
  expires_at datetimeoffset(3) NOT NULL,
  CONSTRAINT idempotency_keys_pk PRIMARY KEY (tenant_id, user_id, idempotency_key)
);
--> statement-breakpoint
CREATE INDEX idempotency_keys_expires_idx ON idempotency_keys (tenant_id, expires_at);
--> statement-breakpoint
CREATE SECURITY POLICY rls.idempotency_keys_isolation
  ADD FILTER PREDICATE rls.tenant_predicate(tenant_id) ON dbo.idempotency_keys,
  ADD BLOCK PREDICATE rls.tenant_predicate(tenant_id) ON dbo.idempotency_keys AFTER INSERT,
  ADD BLOCK PREDICATE rls.tenant_predicate(tenant_id) ON dbo.idempotency_keys AFTER UPDATE
  WITH (STATE = ON, SCHEMABINDING = ON);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON dbo.idempotency_keys TO wansurvey_app;
