-- Fencing for the e-mail and SMS dispatcher (audit I2, I3). A dispatcher stamps the invitations
-- it leases with a token of its own (lease_owner) and, before each send, checks and extends its
-- lease with that token; whatever it records afterwards is conditional on it too. So a batch that
-- outlives its lease neither sends what another dispatcher has taken since nor overwrites what
-- that one records.
--   lease_owner      the dispatcher run holding the lease (NULL: none).
--   send_started_at  when the message now being sent was first tried: SMS providers that dedupe
--                    retries (Azure Communication Services) are told this time with the request
--                    id, so a resend after a crash is recognised. Cleared once the attempt is
--                    recorded (sent or failed).
ALTER TABLE dbo.invitations ADD
  lease_owner uniqueidentifier NULL,
  send_started_at datetimeoffset(3) NULL;
