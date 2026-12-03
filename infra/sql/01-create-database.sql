/*
  WanSurvey, step 1 of 2: the database and its owner. (Does the database already exist? Use
  01-existing-database.sql instead: it creates nothing.)
  Run it ONCE, before the first start, as a login that may create databases and logins (sysadmin).

  Plain T-SQL, for any client (SSMS, Azure Data Studio...): connect to `master`, write the four
  values in the DECLARE lines below and run the whole file.

  Names are yours: the database, the owner, the schema and the two users (the application's and a
  read-only one) are chosen in the settings of the application (see 02-migrate.md); nothing here or
  in the application is tied to a fixed name any more.

  Least privilege, in three roles:
    OWNER   @OwnerLogin     owns the database (it is `dbo` in it) and applies the migrations. Used only
                             to deploy; it has no server role. Disable it when not deploying.
    APP     (DATABASE_URL)   the application. A server login and its user in the database, without any
                             role: it gets table by table what the migrations GRANT it, always under
                             row-level security, and the application's schema as its default.
    READER  (optional)       reads only the views of the analysis model without personal data (bi_lector_*), never the application's tables.

  The database is NOT contained and no server setting changes: nothing here or in the migrations
  needs `contained database authentication` or CONTAINMENT = PARTIAL.

  The APP and READER logins and users are made either
    - by the migrations, from the URLs you give them with the password in each
      (DATABASE_MANAGE_USERS=true, the default), or by 03-users.sql: then the OWNER needs the server
      permission ALTER ANY LOGIN, to create the logins and set their passwords (at every migration
      run: each sets the passwords of the URLs). Set @OwnerCanMakeLogins below to 1 to grant it here.
      It is broad: it can also change the password of any login that is not sysadmin; or
    - by the DBA, beforehand (03-users.sql run by the DBA, or by hand): set DATABASE_MANAGE_USERS=false
      (db:script --users-by-dba) and leave @OwnerCanMakeLogins at 0: the owner then needs no server
      permission at all.
  04-check-permissions.sql checks them and 05-drop-users.sql removes the reader.

  Passwords: SQL Server's policy asks for 8+ characters from three of four classes, and not the name.
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;

-- Write these four values:
DECLARE @DbName sysname = N'survey_prod';
DECLARE @OwnerLogin sysname = N'survey_owner';
DECLARE @OwnerPassword nvarchar(128) = N'<<password of the owner>>';
-- 1: the owner makes the logins of the users (migrations or 03-users.sql): GRANT ALTER ANY LOGIN.
-- 0: the DBA makes them (DATABASE_MANAGE_USERS=false); the owner gets no server permission.
DECLARE @OwnerCanMakeLogins bit = 1;

DECLARE @sql nvarchar(max);
IF DB_NAME() <> N'master' THROW 50001, 'Connect to the master database to run this file.', 1;
IF @OwnerPassword LIKE N'<<%' THROW 50001, 'Write the owner password in the DECLARE lines at the top of the file.', 1;
IF @DbName LIKE N'%[^A-Za-z0-9_.-]%' OR @OwnerLogin LIKE N'%[^A-Za-z0-9_]%'
  THROW 50001, 'Names: letters, digits and underscores.', 1;

-- The owner: a login, not a member of any server role.
IF SUSER_ID(@OwnerLogin) IS NULL
BEGIN
  SET @sql = N'CREATE LOGIN ' + QUOTENAME(@OwnerLogin) + N' WITH PASSWORD = ' + QUOTENAME(@OwnerPassword, '''')
    + N', CHECK_POLICY = ON, DEFAULT_DATABASE = [master]';
  EXEC (@sql);
END;
-- The logins of the application's users (CREATE LOGIN / ALTER LOGIN ... WITH PASSWORD).
IF @OwnerCanMakeLogins = 1
BEGIN
  SET @sql = N'GRANT ALTER ANY LOGIN TO ' + QUOTENAME(@OwnerLogin);
  EXEC (@sql);
END;

IF DB_ID(@DbName) IS NULL
BEGIN
  SET @sql = N'CREATE DATABASE ' + QUOTENAME(@DbName);
  EXEC (@sql);
END;
-- Reads see the last committed version instead of waiting for writers (07-read-committed-snapshot.sql).
IF EXISTS (SELECT 1 FROM sys.databases WHERE name = @DbName AND is_read_committed_snapshot_on = 0)
BEGIN
  SET @sql = N'ALTER DATABASE ' + QUOTENAME(@DbName) + N' SET READ_COMMITTED_SNAPSHOT ON WITH ROLLBACK IMMEDIATE';
  EXEC (@sql);
END;
-- The owner of the database is `dbo` in it: the migrations, and the owner procedures that the
-- application runs (EXECUTE AS OWNER), act as dbo, which the row-level security lets through.
SET @sql = N'ALTER AUTHORIZATION ON DATABASE::' + QUOTENAME(@DbName) + N' TO ' + QUOTENAME(@OwnerLogin);
EXEC (@sql);

PRINT N'Step 1 done. Now apply the migrations (see 02-migrate.md).';
