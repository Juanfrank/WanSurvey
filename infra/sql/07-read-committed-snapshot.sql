/*
  WanSurvey, optional: READ_COMMITTED_SNAPSHOT on the application's database (SQL Server and Azure
  SQL Managed Instance; Azure SQL Database has it on already).

  With it on, a read sees the last committed version of a row instead of waiting for the locks of
  a writer: the nightly retention, a large import or a long export no longer make the screens of
  other users wait (and answer 503 BUSY after DB_LOCK_TIMEOUT_MS). The application works either
  way. The migrations turn it on themselves, after their transaction, when the login that runs
  them may (ALTER on the database: the owner may); otherwise they log a warning naming this file.
  Running this first, at a quiet time, spares the requests that the migrations' change would
  interrupt during a deploy.

  Run it as the owner of the database or a sysadmin, connected to the application's database. Safe
  to repeat: when it is on already it does nothing. WITH ROLLBACK IMMEDIATE rolls back the
  transactions other sessions have open in the database at that moment: run it with the
  application stopped, or at a quiet time. It adds the row versions to tempdb (in SQL Server 2019+
  with accelerated database recovery, to the database itself): a little more space and I/O.
*/
SET NOCOUNT ON;

IF DB_NAME() IN (N'master', N'model', N'msdb', N'tempdb')
  THROW 50001, 'Connect to the application''s database to run this file.', 1;
IF EXISTS (SELECT 1 FROM sys.databases WHERE database_id = DB_ID() AND is_read_committed_snapshot_on = 1)
  PRINT N'READ_COMMITTED_SNAPSHOT is already on in ' + DB_NAME() + N': nothing to do.';
ELSE
BEGIN
  ALTER DATABASE CURRENT SET READ_COMMITTED_SNAPSHOT ON WITH ROLLBACK IMMEDIATE;
  PRINT N'READ_COMMITTED_SNAPSHOT is now on in ' + DB_NAME() + N'.';
END;
