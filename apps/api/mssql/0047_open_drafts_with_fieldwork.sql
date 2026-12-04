-- ADR 0003: a draft project is set up, not worked; fieldwork waits until it is opened. Before
-- this, a draft could already work in the field, so every draft that has done some becomes
-- active: an interview, an invitation (sent, queued to be sent, or a personal link handed out),
-- an open link that is on, a case handed to someone, or a case downloaded to or synced from a
-- device. No project that is working today stops. Drafts with none of these stay drafts.
UPDATE p SET status = N'active'
FROM dbo.projects p
WHERE p.status = N'draft'
  AND (EXISTS (SELECT 1 FROM dbo.interviews i WHERE i.project_id = p.id)
    OR EXISTS (SELECT 1 FROM dbo.invitations v WHERE v.project_id = p.id)
    OR EXISTS (SELECT 1 FROM dbo.open_links l WHERE l.project_id = p.id AND l.active = 1)
    OR EXISTS (SELECT 1 FROM dbo.cases c WHERE c.project_id = p.id
      AND (c.assigned_to IS NOT NULL OR c.checked_out_device IS NOT NULL))
    OR EXISTS (SELECT 1 FROM dbo.device_syncs d WHERE d.project_id = p.id));
