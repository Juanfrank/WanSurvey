/*
  WanSurvey, optional: remove a SQL user: to retire the reader, to lock out a user that must not
  connect any more, or to start again with other names. Run it in the database, as the OWNER (with
  the server permission ALTER ANY LOGIN, to drop the login too) or as the DBA.

  Plain T-SQL, for any client: connect to the database, write the user in the DECLARE line below
  and run the whole file.

  It drops the user and its permissions on the database and then, on SQL Server and Managed
  Instance, the server LOGIN of the same name that the dropped user was for (03-users.sql and the
  migrations make one login per user). WARNING: a login belongs to the SERVER, not to this database:
  if the same login is also a user of another database (another installation on the server using
  the same name), dropping it locks that one out too. It is kept when it is a user of any other
  database you can see, when it has a server role or permission, or when @dropLogin = 0. Without
  ALTER ANY LOGIN the user is dropped and the login is left, with a message for the DBA. A contained
  user (Azure SQL Database, or an earlier release) has no login to remove.
  Nothing else changes: the schema, the tables and the data stay. To change only a password, run
  03-users.sql again.

  It refuses the READ/WRITE user: that one holds grants on tables and procedures that only the
  migrations give, once, and a user made again would have none. A user that may write to a table or
  run a procedure is taken for it. To retire it for good, drop it by hand knowing the application stops, and make a
  new database from step 1 if it must come back.
*/
SET NOCOUNT ON;

-- The user to drop, and whether its login goes too (1) or stays (0):
DECLARE @u sysname = N'survey_ro';
DECLARE @dropLogin bit = 1;

IF USER_NAME() <> N'dbo' THROW 50001, 'Run it as the owner of the database (dbo), or as a sysadmin.', 1;
IF @u IN (N'dbo', N'guest', N'sys', N'INFORMATION_SCHEMA') OR @u LIKE N'%[^A-Za-z0-9_]%'
  THROW 50001, 'Not a user of the application.', 1;
-- (The reader has only SELECT on the bi_lector_ views; the read/write user may write and run procedures.)
IF EXISTS (SELECT 1 FROM sys.database_permissions WHERE grantee_principal_id = DATABASE_PRINCIPAL_ID(@u) AND class = 1
           AND state IN ('G', 'W') AND permission_name IN ('INSERT', 'UPDATE', 'DELETE', 'EXECUTE'))
  THROW 50001, 'This user may write to tables or run procedures: it is the read/write user, which is not dropped here.', 1;

DECLARE @sql nvarchar(max), @login sysname, @lsid varbinary(85);
-- The login this user is for (none for a contained user).
SELECT @login = SUSER_SNAME(sid) FROM sys.database_principals WHERE name = @u AND authentication_type = 1;
IF DATABASE_PRINCIPAL_ID(@u) IS NULL
  PRINT N'No such user in this database.';
ELSE
BEGIN
  SET @sql = N'DROP USER ' + QUOTENAME(@u);
  EXEC (@sql);
  PRINT N'User dropped.';
END;

-- The server login the dropped user was for, only if it has the user's name (never another login,
-- and never a login whose user was not found here: it may be another installation's).
IF @login IS NOT NULL AND @login <> @u SET @login = NULL;
IF @login IS NULL
  PRINT N'No server login to drop.';
ELSE IF @dropLogin = 0
  PRINT N'The server login ' + @login + N' is kept (@dropLogin = 0).';
ELSE IF HAS_PERMS_BY_NAME(NULL, NULL, 'ALTER ANY LOGIN') <> 1
  PRINT N'The server login ' + @login + N' is kept: dropping it needs the server permission ALTER ANY LOGIN. The DBA drops it in master: DROP LOGIN ' + QUOTENAME(@login) + N';';
ELSE IF EXISTS (SELECT 1 FROM sys.server_role_members WHERE member_principal_id = SUSER_ID(@login))
     OR EXISTS (SELECT 1 FROM sys.server_permissions WHERE grantee_principal_id = SUSER_ID(@login) AND state IN ('G', 'W') AND type <> 'COSQ')
  PRINT N'The server login ' + @login + N' is kept: it has a server role or permission, so it is not only this application''s.';
ELSE
BEGIN
  -- Is it a user of another database? (Only the databases this login can open are looked at.)
  SET @lsid = SUSER_SID(@login);
  DECLARE @others nvarchar(max) = N'', @d sysname, @n int;
  DECLARE dbs CURSOR LOCAL FAST_FORWARD FOR
    SELECT name FROM sys.databases WHERE name <> DB_NAME() AND state = 0 AND HAS_DBACCESS(name) = 1;
  OPEN dbs;
  FETCH NEXT FROM dbs INTO @d;
  WHILE @@FETCH_STATUS = 0
  BEGIN
    SET @sql = N'SELECT @n = COUNT(*) FROM ' + QUOTENAME(@d) + N'.sys.database_principals WHERE sid = @s';
    BEGIN TRY
      EXEC sp_executesql @sql, N'@s varbinary(85), @n int OUTPUT', @s = @lsid, @n = @n OUTPUT;
      IF @n > 0 SET @others += CASE WHEN @others = N'' THEN N'' ELSE N', ' END + @d;
    END TRY
    BEGIN CATCH
    END CATCH;
    FETCH NEXT FROM dbs INTO @d;
  END;
  CLOSE dbs;
  DEALLOCATE dbs;
  IF @others <> N''
    PRINT N'The server login ' + @login + N' is kept: it is also a user of ' + @others + N'.';
  ELSE
  BEGIN
    BEGIN TRY
      SET @sql = N'DROP LOGIN ' + QUOTENAME(@login);
      EXEC (@sql);
      PRINT N'Server login dropped.';
    END TRY
    BEGIN CATCH
      PRINT N'The server login ' + @login + N' is kept: ' + ERROR_MESSAGE() + N' (drop it later: DROP LOGIN ' + QUOTENAME(@login) + N').';
    END CATCH;
  END;
END;
