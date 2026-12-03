/*
  WanSurvey, step 1 for a database that ALREADY EXISTS: it creates no database and touches none of
  its contents. Use it instead of 01-create-database.sql. Run it ONCE as a login that may change the
  owner of the database and grant server permissions (sysadmin, or your DBA).

  Plain T-SQL, for any client: connect to `master`, write the four values in the DECLARE lines
  below and run the whole file.

  It changes no server setting and does not make the database contained: the application's users
  are made from server logins (on Azure SQL Database, contained users, which need no setting).

  What it does:
    1. The OWNER of the migrations. The migrations and the application's owner procedures run as `dbo`,
       the owner of the database, which the row-level security lets through, so the login that migrates
       must be the owner of the database. Two ways:
         @owner = N'survey_owner'  makes that login (if it does not exist) and makes it the owner of
                                   the database. This CHANGES the owner of the database: do not use it
                                   if other applications depend on the current one.
         @owner = N'keep'          leaves the owner as it is; use that owner's login as
                                   DATABASE_ADMIN_URL. @ownerPassword is not used.
    2. Only if @ownerCanMakeLogins = 1: grants that owner the server permission ALTER ANY LOGIN, which
       it needs to make the logins of the application's users and set their passwords (the migrations
       with DATABASE_MANAGE_USERS=true, at every run, or 03-users.sql run by the owner). It is broad:
       it can also change the password of any login that is not sysadmin. With 0 the DBA makes the
       logins and users (03-users.sql, or by hand) and you set DATABASE_MANAGE_USERS=false.
  With @owner = N'keep' and @ownerCanMakeLogins = 0 this file does nothing useful: you need not run
  it, only migrate as the current owner of the database.

  The tables go in their own schema (DATABASE_SCHEMA, for example "survey"), created by the
  migrations or by 03-users.sql; nothing existing is altered. The application's user and the
  read-only one are made as described in 02-migrate.md.

  READ_COMMITTED_SNAPSHOT (reads that do not wait for writers) is not changed here. The migrations
  turn it on, once, when the owner may (07-read-committed-snapshot.sql says how and what it costs).
  It is a setting of the whole database: if other applications share it, check them with it first.
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;

-- Write these four values (@owner = N'keep' leaves the owner as it is):
DECLARE @db sysname = N'my_database';
DECLARE @owner sysname = N'survey_owner';
DECLARE @ownerPassword nvarchar(128) = N'<<password of the owner>>';
-- 1: the owner makes the logins of the users (GRANT ALTER ANY LOGIN); 0: the DBA makes them.
DECLARE @ownerCanMakeLogins bit = 1;

DECLARE @sql nvarchar(max);
IF DB_NAME() <> N'master' THROW 50001, 'Connect to the master database to run this file.', 1;
IF DB_ID(@db) IS NULL THROW 50001, 'The database does not exist: this script is for one that does (otherwise use 01-create-database.sql).', 1;
IF @owner <> N'keep' AND @ownerPassword LIKE N'<<%'
  THROW 50001, 'Write the owner password in the DECLARE lines at the top of the file (or use N''keep'').', 1;
IF @owner = N'keep'
BEGIN
  DECLARE @cur sysname = SUSER_SNAME((SELECT owner_sid FROM sys.databases WHERE name = @db));
  PRINT N'The owner of the database stays: ' + ISNULL(@cur, N'(no login)') + N'. Migrate as that login.';
  IF @ownerCanMakeLogins = 1 AND (@cur IS NULL OR IS_SRVROLEMEMBER(N'sysadmin', @cur) = 1)
    PRINT N'It is no login (nothing to grant to), or a sysadmin (which may already make logins): nothing granted.';
END;

-- The owner.
IF @owner <> N'keep'
BEGIN
  IF SUSER_ID(@owner) IS NULL
  BEGIN
    SET @sql = N'CREATE LOGIN ' + QUOTENAME(@owner) + N' WITH PASSWORD = ' + QUOTENAME(@ownerPassword, '''')
      + N', CHECK_POLICY = ON, DEFAULT_DATABASE = [master]';
    EXEC (@sql);
  END;
  SET @sql = N'ALTER AUTHORIZATION ON DATABASE::' + QUOTENAME(@db) + N' TO ' + QUOTENAME(@owner);
  EXEC (@sql);
END;

-- The logins of the application's users (CREATE LOGIN / ALTER LOGIN ... WITH PASSWORD).
IF @ownerCanMakeLogins = 1
BEGIN
  DECLARE @to sysname = CASE WHEN @owner = N'keep' THEN SUSER_SNAME((SELECT owner_sid FROM sys.databases WHERE name = @db)) ELSE @owner END;
  IF @to IS NOT NULL AND IS_SRVROLEMEMBER(N'sysadmin', @to) = 0
  BEGIN
    SET @sql = N'GRANT ALTER ANY LOGIN TO ' + QUOTENAME(@to);
    EXEC (@sql);
    PRINT N'Granted ALTER ANY LOGIN to ' + @to + N'.';
  END;
END;
PRINT N'Step 1 done. Now apply the migrations (see 02-migrate.md).';
