/*
  WanSurvey, optional: what the two SQL users may do, and whether it is what it should be.
  Read-only: it changes nothing. Run it as the owner, in the database, after the migrations and
  whenever the permissions are in doubt (after a restore, a deployment or a change by a DBA).

  Plain T-SQL, for any client: connect to the database as the owner, write the names in the
  DECLARE lines below and run the whole file.

  An empty @ro skips the reader. Prints, for each user, its kind, the server login it is for (users
  made from logins, on SQL Server and Managed Instance; none for a contained user), its default
  schema, roles and permissions, then CHECK lines: OK or FAIL (a FAIL ends with an error). The login
  must be in no server role. (The owner sees the logins of others only with the server permission
  ALTER ANY LOGIN or VIEW ANY DEFINITION: without it the login shows as not visible.)
*/
SET NOCOUNT ON;

-- Write the names:
DECLARE @schema sysname = N'survey';
DECLARE @rw sysname = N'survey_rw';
DECLARE @ro sysname = N'survey_ro';            -- empty: no read-only user

IF USER_NAME() <> N'dbo' THROW 50001, 'Run it as the owner of the database (dbo).', 1;

PRINT N'== Users ==';
SELECT p.name AS [user], p.type_desc AS [type], p.default_schema_name AS default_schema,
       CASE WHEN p.authentication_type = 2 THEN 'contained (database password)' WHEN p.authentication_type = 1 THEN 'server login' ELSE p.authentication_type_desc COLLATE DATABASE_DEFAULT END AS authentication,
       CASE WHEN p.authentication_type = 1 THEN ISNULL(SUSER_SNAME(p.sid), N'(not visible to you, or orphaned: no login has its SID)' COLLATE DATABASE_DEFAULT) ELSE N'(none)' COLLATE DATABASE_DEFAULT END AS [login],
       ISNULL((SELECT STRING_AGG(r.name COLLATE DATABASE_DEFAULT, ', ') FROM sys.database_role_members m
               JOIN sys.database_principals r ON r.principal_id = m.role_principal_id
               WHERE m.member_principal_id = p.principal_id), N'(no role)' COLLATE DATABASE_DEFAULT) AS roles
FROM sys.database_principals p WHERE p.name IN (@rw, @ro);

PRINT N'== Permissions granted or denied (schema and database level) ==';
SELECT u.name AS [user], dp.state_desc AS [state], dp.permission_name AS permission,
       CASE dp.class WHEN 0 THEN N'database' WHEN 3 THEN N'schema ' + SCHEMA_NAME(dp.major_id) COLLATE DATABASE_DEFAULT
            ELSE dp.class_desc COLLATE DATABASE_DEFAULT END AS [on]
FROM sys.database_permissions dp JOIN sys.database_principals u ON u.principal_id = dp.grantee_principal_id
WHERE u.name IN (@rw, @ro) AND dp.class IN (0, 3)
ORDER BY u.name, [on], dp.permission_name;

PRINT N'== Objects granted to the read/write user, by kind ==';
SELECT o.type_desc AS kind, dp.permission_name AS permission, COUNT(*) AS objects
FROM sys.database_permissions dp
JOIN sys.database_principals u ON u.principal_id = dp.grantee_principal_id
JOIN sys.objects o ON o.object_id = dp.major_id AND dp.class = 1
WHERE u.name = @rw AND dp.state IN ('G', 'W') AND SCHEMA_NAME(o.schema_id) = @schema
GROUP BY o.type_desc, dp.permission_name ORDER BY o.type_desc, dp.permission_name;

PRINT N'== Checks ==';
DECLARE @bad int = 0;
DECLARE @t TABLE (item nvarchar(200), ok bit);
-- Read/write: no role, no schema- or database-level power, no write on the audit log.
INSERT @t SELECT N'rw exists, default schema ' + @schema, CASE WHEN EXISTS (SELECT 1 FROM sys.database_principals WHERE name = @rw AND default_schema_name = @schema) THEN 1 ELSE 0 END;
-- The login of the user (a contained user has none): not in a server role that you can see. (A login
-- the owner cannot see, without VIEW ANY DEFINITION or ALTER ANY LOGIN, is not checked here.)
DECLARE @kind nvarchar(max) = N'
  DECLARE @l sysname = (SELECT SUSER_SNAME(p.sid) FROM sys.database_principals p WHERE p.name = @n AND p.authentication_type = 1);
  SELECT @ok = CASE WHEN @l IS NOT NULL AND (ISNULL(IS_SRVROLEMEMBER(N''sysadmin'', @l), 0) = 1
      OR EXISTS (SELECT 1 FROM sys.server_role_members m WHERE m.member_principal_id = SUSER_ID(@l))) THEN 0 ELSE 1 END;';
DECLARE @ok bit;
EXEC sp_executesql @kind, N'@n sysname, @ok bit OUTPUT', @n = @rw, @ok = @ok OUTPUT;
INSERT @t SELECT N'rw: its server login, if any, is in no server role', @ok;
INSERT @t SELECT N'rw is in no role', CASE WHEN NOT EXISTS (SELECT 1 FROM sys.database_role_members m WHERE m.member_principal_id = DATABASE_PRINCIPAL_ID(@rw)) THEN 1 ELSE 0 END;
INSERT @t SELECT N'rw has nothing on schemas or the database (only table by table)', CASE WHEN NOT EXISTS (SELECT 1 FROM sys.database_permissions dp WHERE dp.grantee_principal_id = DATABASE_PRINCIPAL_ID(@rw) AND dp.class IN (0, 3) AND dp.state IN ('G', 'W') AND dp.permission_name <> 'CONNECT') THEN 1 ELSE 0 END;
DECLARE @audit nvarchar(300) = QUOTENAME(@schema) + N'.audit_log';
IF OBJECT_ID(@audit) IS NOT NULL
BEGIN
  DECLARE @w int, @sql nvarchar(max) = N'EXECUTE AS USER = ' + QUOTENAME(@rw, '''') + N'; SELECT @w = CASE WHEN HAS_PERMS_BY_NAME(@o, ''OBJECT'', ''UPDATE'') = 1 OR HAS_PERMS_BY_NAME(@o, ''OBJECT'', ''DELETE'') = 1 OR HAS_PERMS_BY_NAME(@o, ''OBJECT'', ''ALTER'') = 1 THEN 1 ELSE 0 END; REVERT;';
  EXEC sp_executesql @sql, N'@o nvarchar(300), @w int OUTPUT', @o = @audit, @w = @w OUTPUT;
  INSERT @t SELECT N'rw cannot update, delete or alter the audit log', CASE WHEN @w = 0 THEN 1 ELSE 0 END;
END;
IF @ro <> N''
BEGIN
  INSERT @t SELECT N'ro exists, default schema ' + @schema, CASE WHEN EXISTS (SELECT 1 FROM sys.database_principals WHERE name = @ro AND default_schema_name = @schema) THEN 1 ELSE 0 END;
  EXEC sp_executesql @kind, N'@n sysname, @ok bit OUTPUT', @n = @ro, @ok = @ok OUTPUT;
  INSERT @t SELECT N'ro: its server login, if any, is in no server role', @ok;
  INSERT @t SELECT N'ro is in no role', CASE WHEN NOT EXISTS (SELECT 1 FROM sys.database_role_members m WHERE m.member_principal_id = DATABASE_PRINCIPAL_ID(@ro)) THEN 1 ELSE 0 END;
  -- As the reader: how many of its views (bi_lector_*) it can read, how many others (the model's
  -- own bi_ tables, with personal answers, included), and whether it can write or run anything.
  DECLARE @r nvarchar(max) = N'EXECUTE AS USER = ' + QUOTENAME(@ro, '''') + N';
    SELECT @model = SUM(CASE WHEN o.name LIKE N''bi[_]lector[_]%'' AND o.type = ''V'' AND HAS_PERMS_BY_NAME(QUOTENAME(@s) + N''.'' + QUOTENAME(o.name), N''OBJECT'', N''SELECT'') = 1 THEN 1 ELSE 0 END),
           @modelTotal = SUM(CASE WHEN o.name LIKE N''bi[_]lector[_]%'' AND o.type = ''V'' THEN 1 ELSE 0 END),
           @others = SUM(CASE WHEN NOT (o.name LIKE N''bi[_]lector[_]%'' AND o.type = ''V'') AND HAS_PERMS_BY_NAME(QUOTENAME(@s) + N''.'' + QUOTENAME(o.name), N''OBJECT'', N''SELECT'') = 1 THEN 1 ELSE 0 END)
      FROM sys.objects o WITH (NOLOCK)
      WHERE o.schema_id = SCHEMA_ID(@s) AND o.type IN (''U'', ''V'') AND o.is_ms_shipped = 0;
    SELECT @writes = CASE WHEN HAS_PERMS_BY_NAME(@s, ''SCHEMA'', ''INSERT'') = 1 OR HAS_PERMS_BY_NAME(@s, ''SCHEMA'', ''UPDATE'') = 1 OR HAS_PERMS_BY_NAME(@s, ''SCHEMA'', ''DELETE'') = 1 OR HAS_PERMS_BY_NAME(@s, ''SCHEMA'', ''EXECUTE'') = 1 OR HAS_PERMS_BY_NAME(@s, ''SCHEMA'', ''ALTER'') = 1 THEN 1 ELSE 0 END;
    REVERT;';
  DECLARE @model int, @modelTotal int, @others int, @writes int;
  EXEC sp_executesql @r, N'@s sysname, @model int OUTPUT, @modelTotal int OUTPUT, @others int OUTPUT, @writes int OUTPUT', @s = @schema, @model = @model OUTPUT, @modelTotal = @modelTotal OUTPUT, @others = @others OUTPUT, @writes = @writes OUTPUT;
  INSERT @t SELECT N'ro can read every view of the analysis model made for it (bi_lector_*)', CASE WHEN @modelTotal > 0 AND @model = @modelTotal THEN 1 ELSE 0 END;
  INSERT @t SELECT N'ro cannot read any other table or view of schema ' + @schema + N' (the bi_ tables with personal answers included)', CASE WHEN ISNULL(@others, 0) = 0 THEN 1 ELSE 0 END;
  INSERT @t SELECT N'ro cannot write, run or alter anything in schema ' + @schema, CASE WHEN @writes = 0 THEN 1 ELSE 0 END;
END;
SELECT CASE ok WHEN 1 THEN 'OK  ' ELSE 'FAIL' END AS result, item FROM @t;
SELECT @bad = COUNT(*) FROM @t WHERE ok = 0;
IF @bad > 0 THROW 50003, 'Some permission checks failed (see the FAIL lines).', 1;
PRINT N'All permission checks passed.';
