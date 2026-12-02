-- A second-factor code (or the password of an invitation to an existing account) is counted
-- BEFORE it is checked, in one statement: the row is locked by the UPDATE, so attempts sent at
-- the same moment are counted one after the other, and once the count reaches @max the account
-- locks and the attempts that follow are refused without being checked. (Checking the lock first
-- and counting the failure afterwards let a burst of attempts all be checked before any count.)
-- A right answer then calls account_succeeded, which clears the count again.
--   locked_until  the account was already locked: this attempt must not be checked at all.
--   locks_at      this attempt was the last one allowed: the account is locked from now (the
--                 attempt is still checked; if it is right, account_succeeded lifts the lock).
CREATE PROCEDURE dbo.account_attempt @user_id uniqueidentifier, @max int, @lock_seconds int
  WITH EXECUTE AS OWNER
AS
BEGIN
  SET NOCOUNT ON;
  DECLARE @now datetimeoffset(3) = SYSDATETIMEOFFSET();
  DECLARE @r TABLE (was datetimeoffset(3) NULL, now_until datetimeoffset(3) NULL);
  UPDATE dbo.users SET
    failed_logins = CASE WHEN locked_until > @now THEN failed_logins
                         WHEN failed_logins + 1 >= @max THEN 0
                         ELSE failed_logins + 1 END,
    locked_until = CASE WHEN locked_until > @now THEN locked_until
                        WHEN failed_logins + 1 >= @max THEN DATEADD(second, @lock_seconds, @now)
                        ELSE locked_until END
  OUTPUT deleted.locked_until, inserted.locked_until INTO @r
  WHERE id = @user_id;
  SELECT CASE WHEN was > @now THEN was END AS locked_until,
         CASE WHEN (was IS NULL OR was <= @now) AND now_until > @now THEN now_until END AS locks_at
  FROM @r;
END;
--> statement-breakpoint
GRANT EXECUTE ON dbo.account_attempt TO wansurvey_app;
