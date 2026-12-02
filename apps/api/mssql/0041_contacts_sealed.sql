-- Direct contacts sealed at rest (security audit M11). Phones, e-mails and addresses are kept
-- AES-256-GCM sealed by the application (`contactSeal`, apps/api/src/common/keys.ts), bound to
-- their column and organisation, in:
--   contacts.value, frame_units.contacts (the JSON list, whole), invitations.email,
--   suppressions.email, no_contact.value, participations.value, sample_import_rows.data (the
--   imported row, whole).
-- The database cannot compare sealed values, so the columns compared for equality get a keyed
-- hash (`*_hash`, HMAC-SHA256 with a key derived from the index root, trimmed and in lower case),
-- which the indexes use instead of the value.
-- Rows written before this stay plain, with no hash, until the `pii.encrypt` job seals them (at
-- the worker's start, then hourly): it needs the key, which the database never sees. Lookups
-- meanwhile also compare the plain value of rows without a hash.
-- A sealed value is longer than the plain one: the columns widen (2000 characters holds a sealed
-- value of 450), and lose the indexes and JSON checks on the plain value.
DROP INDEX contacts_value_idx ON contacts;
--> statement-breakpoint
ALTER TABLE contacts ALTER COLUMN value nvarchar(2000) NOT NULL;
--> statement-breakpoint
ALTER TABLE contacts ADD value_hash varchar(64) NULL;
--> statement-breakpoint
CREATE INDEX contacts_value_idx ON contacts (tenant_id, value_hash) INCLUDE (type, case_id);
--> statement-breakpoint
ALTER TABLE frame_units DROP CONSTRAINT funits_contacts_json;
--> statement-breakpoint
DROP INDEX invitations_address_idx ON invitations;
--> statement-breakpoint
ALTER TABLE invitations ALTER COLUMN email nvarchar(2000) NULL;
--> statement-breakpoint
ALTER TABLE invitations ADD email_hash varchar(64) NULL;
--> statement-breakpoint
CREATE INDEX invitations_address_idx ON invitations (email_hash);
--> statement-breakpoint
-- The invitations not sealed yet, for the opt-out above: empty once the job has run.
CREATE INDEX invitations_unsealed_idx ON invitations (tenant_id) INCLUDE (email)
  WHERE email_hash IS NULL AND email IS NOT NULL;
--> statement-breakpoint
DROP INDEX suppressions_uq ON suppressions;
--> statement-breakpoint
ALTER TABLE suppressions ALTER COLUMN email nvarchar(2000) COLLATE Latin1_General_100_CI_AS NOT NULL;
--> statement-breakpoint
ALTER TABLE suppressions ADD email_hash varchar(64) NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX suppressions_uq ON suppressions (tenant_id, email_hash)
  WHERE email_hash IS NOT NULL;
--> statement-breakpoint
DROP INDEX no_contact_active_uq ON no_contact;
--> statement-breakpoint
DROP INDEX no_contact_value_idx ON no_contact;
--> statement-breakpoint
ALTER TABLE no_contact ALTER COLUMN value nvarchar(2000) NOT NULL;
--> statement-breakpoint
ALTER TABLE no_contact ADD value_hash varchar(64) NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX no_contact_active_uq ON no_contact (tenant_id, kind, value_hash)
  WHERE lifted_at IS NULL AND value_hash IS NOT NULL;
--> statement-breakpoint
CREATE INDEX no_contact_value_idx ON no_contact (tenant_id, value_hash);
--> statement-breakpoint
DROP INDEX participations_value_idx ON participations;
--> statement-breakpoint
ALTER TABLE participations ALTER COLUMN value nvarchar(2000) NOT NULL;
--> statement-breakpoint
ALTER TABLE participations ADD value_hash varchar(64) NULL;
--> statement-breakpoint
CREATE INDEX participations_value_idx ON participations (tenant_id, value_hash, occurred_at DESC);
--> statement-breakpoint
ALTER TABLE sample_import_rows DROP CONSTRAINT simportrows_json;
--> statement-breakpoint
-- An SMS opt-out finds the organisations that wrote to the number by its hash (the same in every
-- organisation); an invitation not sealed yet, by the number itself.
ALTER PROCEDURE dbo.tenants_invited_at @address nvarchar(450), @hash varchar(64) = NULL
  WITH EXECUTE AS OWNER
AS
BEGIN
  SET NOCOUNT ON;
  SELECT DISTINCT tenant_id FROM dbo.invitations
  WHERE email_hash = @hash OR (email_hash IS NULL AND email = @address);
END;
--> statement-breakpoint
-- The job seals the suppressions written before this (and seals them again when the key rotates):
-- the application may now update them, within its organisation.
ALTER SECURITY POLICY rls.cawi_isolation
  ADD BLOCK PREDICATE rls.tenant_predicate(tenant_id) ON dbo.suppressions AFTER UPDATE;
--> statement-breakpoint
GRANT UPDATE ON dbo.suppressions TO wansurvey_app;
