/*
  WanSurvey, optional: create or update the schema and the two SQL users by hand.
  The application and its migrations do the same from DATABASE_URL / DATABASE_READONLY_URL (see
  02-migrate.md); use this script when the DBA wants to make the users and then check them, or to
  change a password or the reader. It can be run as many times as you like: it creates what is
  missing and sets the rest to what it says here. Run it in the database, as the OWNER of step 1
  with the server permission ALTER ANY LOGIN, or as the DBA (a sysadmin); when the DBA runs it
  because the owner lacks ALTER ANY LOGIN, migrate with DATABASE_MANAGE_USERS=false.

  Plain T-SQL, for any client: connect to the database, write the values in the DECLARE lines below
  and run the whole file.

  Leave @ro empty for no read-only user: the reader that exists is then left as it is (to remove
  it, use 05-drop-users.sql).

  The kind of user (nothing here turns on contained database authentication or CONTAINMENT):
    SQL Server, Azure SQL Managed Instance: a server LOGIN of the same name (CREATE LOGIN, or ALTER
      LOGIN ... WITH PASSWORD when it exists, to set the password), and the user FOR that login in
      the database. Making or changing a login needs the server permission ALTER ANY LOGIN. A login
      that exists with a server role or permission is refused. A user of the name that is tied to
      another login, or orphaned (after a restore on another server), is tied to the login of its
      name (ALTER USER ... WITH LOGIN), keeping its grants.
    Azure SQL Database: a contained user with a password (logins are made only in master there; a
      contained user needs no setting on Azure SQL Database).
    A contained user that already exists (made by an earlier release): kept a contained user; only
      its password and default schema are set, and no login nor server permission is needed. To move
      it to a login, see "From contained users to logins" in 02-migrate.md.

  READ/WRITE user (@rw): no role. What it may do on the tables and procedures (table by table, under
  row-level security by organisation) is granted by the migrations, not here, and is not widened
  here: before the first migration it can do nothing, and the migration run (also this same script
  again) leaves its grants alone. It cannot create or alter anything, nor change the audit log.
  READ-ONLY user (@ro): SELECT on the views of the analysis model made for it (bi_lector_*: no
  answers to personal questions, no sample, no positions or notes; everything lives in the one
  schema) and nothing else; explicit DENY of SELECT on every other table and view, the model's own
  bi_ tables included, and of INSERT, UPDATE, DELETE, EXECUTE and ALTER on the schema, which a later
  broad grant to a role cannot override. Run it again after a migration adds tables or views.
  Both use the schema as their default, so that the application writes no schema in its queries.
  The user name in DATABASE_URL / DATABASE_READONLY_URL is the login (the same name).

  Passwords: 8+ characters from three of four classes, and not the name. Names: letters, digits and
  underscores. Choose the schema and the user names before the first migration and keep them.
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;

-- Write these values:
DECLARE @schema sysname = N'survey';
DECLARE @rw sysname = N'survey_rw';
DECLARE @rwPassword nvarchar(128) = N'<<password of the read/write user>>';
DECLARE @ro sysname = N'survey_ro';            -- empty: no read-only user
DECLARE @roPassword nvarchar(128) = N'<<password of the read-only user>>';

IF @schema = N'' OR @rw = N'' OR @schema LIKE N'%[^A-Za-z0-9_]%' OR @rw LIKE N'%[^A-Za-z0-9_]%'
   OR @ro LIKE N'%[^A-Za-z0-9_]%' OR @schema LIKE N'[0-9]%' OR @rw LIKE N'[0-9]%' OR @ro LIKE N'[0-9]%'
  THROW 50001, '@schema, @rw and @ro: letters, digits and underscores, not starting with a digit.', 1;
IF @ro <> N'' AND @ro = @rw THROW 50001, 'The read-only user must not be the read/write user.', 1;
IF USER_NAME() <> N'dbo' THROW 50001, 'Run it as the owner of the database (dbo), or as a sysadmin.', 1;
IF @rwPassword LIKE N'<<%' OR (@ro <> N'' AND @roPassword LIKE N'<<%')
  THROW 50001, 'Write the passwords in the DECLARE lines at the top of the file.', 1;

DECLARE @sql nvarchar(max);
-- The schema (dbo already exists), owned by dbo.
IF SCHEMA_ID(@schema) IS NULL
BEGIN
  SET @sql = N'CREATE SCHEMA ' + QUOTENAME(@schema) + N' AUTHORIZATION dbo';
  EXEC (@sql);
END;

-- The users: created, or their password and default schema set again.
DECLARE @u sysname, @pw nvarchar(128), @i int = 1, @msg nvarchar(2048), @pid int, @auth int,
  @usid varbinary(85), @lsid varbinary(85), @lid int, @ltype char(1);
DECLARE @azureDb bit = CASE WHEN CAST(SERVERPROPERTY('EngineEdition') AS int) = 5 THEN 1 ELSE 0 END;
WHILE @i <= 2
BEGIN
  SELECT @u = CASE @i WHEN 1 THEN @rw ELSE @ro END,
         @pw = CASE @i WHEN 1 THEN @rwPassword ELSE @roPassword END,
         @pid = NULL, @auth = NULL, @usid = NULL, @lid = NULL, @lsid = NULL, @ltype = NULL;
  IF @u <> N''
  BEGIN
    SET @pid = DATABASE_PRINCIPAL_ID(@u);
    SELECT @auth = authentication_type, @usid = sid FROM sys.database_principals WHERE principal_id = @pid;
    IF (@pid IS NOT NULL AND @auth = 2) OR @azureDb = 1
    BEGIN
      -- A contained user: kept as it is (an earlier release), or the kind on Azure SQL Database.
      IF @pid IS NOT NULL AND @auth <> 2
      BEGIN
        SET @msg = N'The user ' + @u + N' exists in this Azure SQL database but is not a contained user with a password: its password is not set here.';
        THROW 50001, @msg, 1;
      END;
      SET @sql = CASE WHEN @pid IS NULL THEN N'CREATE USER ' ELSE N'ALTER USER ' END
        + QUOTENAME(@u) + N' WITH PASSWORD = ' + QUOTENAME(@pw, '''')
        + N', DEFAULT_SCHEMA = ' + QUOTENAME(@schema);
      EXEC (@sql);
    END
    ELSE
    BEGIN
      -- SQL Server and Managed Instance: the server login, then the user for it.
      IF HAS_PERMS_BY_NAME(NULL, NULL, 'ALTER ANY LOGIN') <> 1
      BEGIN
        SET @msg = N'The login running this (' + SUSER_SNAME() + N') lacks the server permission ALTER ANY LOGIN, needed to create the login '
          + @u + N' or set its password. Grant it (in master: GRANT ALTER ANY LOGIN TO ' + QUOTENAME(SUSER_SNAME())
          + N'), or have the DBA run this file, and migrate with DATABASE_MANAGE_USERS=false.';
        THROW 50001, @msg, 1;
      END;
      IF @pid IS NOT NULL AND @auth <> 1
      BEGIN
        SET @msg = N'The user ' + @u + N' exists without a login and cannot be tied to one: drop it (05-drop-users.sql) and run this again.';
        THROW 50001, @msg, 1;
      END;
      SELECT @lid = principal_id, @lsid = sid, @ltype = type FROM sys.server_principals WHERE name = @u;
      IF @lid IS NOT NULL AND (@ltype <> 'S'
        OR EXISTS (SELECT 1 FROM sys.server_role_members WHERE member_principal_id = @lid)
        OR EXISTS (SELECT 1 FROM sys.server_permissions WHERE grantee_principal_id = @lid AND state IN ('G', 'W') AND type <> 'COSQ'))
      BEGIN
        SET @msg = N'The server login ' + @u + N' exists and has a server role or permission, or is not a SQL login: it is not changed here. Choose another name.';
        THROW 50001, @msg, 1;
      END;
      IF @lid IS NOT NULL AND EXISTS (SELECT 1 FROM sys.database_principals WHERE sid = @lsid AND name <> @u)
      BEGIN
        SET @msg = N'The server login ' + @u + N' is already another user of this database: choose another name.';
        THROW 50001, @msg, 1;
      END;
      IF @lid IS NOT NULL AND EXISTS (SELECT 1 FROM sys.server_principals WHERE principal_id = @lid AND is_disabled = 1)
      BEGIN
        SET @msg = N'The server login ' + @u + N' is disabled: the application could not sign in with it. Enable it (ALTER LOGIN ' + QUOTENAME(@u) + N' ENABLE) if it is this application''s, or choose another name.';
        THROW 50001, @msg, 1;
      END;
      IF @lid IS NULL
        SET @sql = N'CREATE LOGIN ' + QUOTENAME(@u) + N' WITH PASSWORD = ' + QUOTENAME(@pw, '''')
          + N', CHECK_POLICY = ON, DEFAULT_DATABASE = ' + QUOTENAME(DB_NAME());
      ELSE
        SET @sql = N'ALTER LOGIN ' + QUOTENAME(@u) + N' WITH PASSWORD = ' + QUOTENAME(@pw, '''')
          + CASE WHEN CAST(LOGINPROPERTY(@u, 'IsLocked') AS int) = 1 THEN N' UNLOCK' ELSE N'' END;
      EXEC (@sql);
      SELECT @lsid = sid FROM sys.server_principals WHERE name = @u;
      SET @sql = CASE
        WHEN @pid IS NULL THEN N'CREATE USER ' + QUOTENAME(@u) + N' FOR LOGIN ' + QUOTENAME(@u) + N' WITH '
        WHEN @usid = @lsid THEN N'ALTER USER ' + QUOTENAME(@u) + N' WITH '
        ELSE N'ALTER USER ' + QUOTENAME(@u) + N' WITH LOGIN = ' + QUOTENAME(@u) + N', ' END
        + N'DEFAULT_SCHEMA = ' + QUOTENAME(@schema);
      EXEC (@sql);
    END;
  END;
  SET @i += 1;
END;

-- The reader: the views of the analysis model without personal data (bi_lector_*) only.
IF @ro <> N''
BEGIN
  IF NOT EXISTS (SELECT 1 FROM sys.objects WHERE schema_id = SCHEMA_ID(@schema) AND name LIKE N'bi[_]lector[_]%')
    PRINT N'Note: the analysis model does not exist yet (the migrations make it); run this script again after them.';
  ELSE
  BEGIN
    SET @sql = N'DECLARE @grants nvarchar(max) = N''''; '
      + N'SELECT @grants += CASE WHEN o.name LIKE N''bi[_]lector[_]%'' AND o.type = ''V'' THEN N''GRANT'' ELSE N''DENY'' END '
      + N'+ N'' SELECT ON '' + QUOTENAME(SCHEMA_NAME(o.schema_id)) + N''.'' + QUOTENAME(o.name) + N'' TO ' + QUOTENAME(@ro) + N';'' + NCHAR(10) '
      + N'FROM sys.objects o WHERE o.schema_id = SCHEMA_ID(N''' + @schema + N''') AND o.type IN (''U'', ''V'') AND o.is_ms_shipped = 0; '
      + N'SET @grants += N''DENY INSERT, UPDATE, DELETE, EXECUTE, ALTER ON SCHEMA::' + QUOTENAME(@schema) + N' TO ' + QUOTENAME(@ro) + N';''; '
      + N'EXEC (@grants);';
    EXEC (@sql);
  END;
END;
PRINT N'Users ready. Check them with 04-check-permissions.sql.';
