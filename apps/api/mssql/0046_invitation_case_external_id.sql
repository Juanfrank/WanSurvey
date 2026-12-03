-- A wave's personal links are listed a page at a time in case order (external id, then link id).
-- The case's external id is copied onto its invitation (cases never change it), so that an index
-- of a wave's links in that order serves each page with a seek: a page reads its own rows, not
-- every link of the wave joined to its case and sorted.
ALTER TABLE dbo.invitations ADD case_external_id nvarchar(450) NULL;
--> statement-breakpoint
-- The links made before: one pass over the invitations (the migration is one transaction).
UPDATE i SET case_external_id = c.external_id
FROM dbo.invitations i JOIN dbo.cases c ON c.id = i.case_id
WHERE i.case_id IS NOT NULL;
--> statement-breakpoint
-- A wave's link always carries it: one without would be missing from the pages.
ALTER TABLE dbo.invitations ADD CONSTRAINT invitations_case_external_ck
  CHECK (wave_id IS NULL OR case_id IS NULL OR case_external_id IS NOT NULL);
--> statement-breakpoint
CREATE INDEX invitations_wave_links_idx ON dbo.invitations (tenant_id, wave_id, case_external_id, id)
  WHERE wave_id IS NOT NULL;
