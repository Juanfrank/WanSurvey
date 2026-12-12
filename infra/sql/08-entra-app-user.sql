/*
  WanSurvey, optional: the application signs in to Azure SQL Database with its managed identity
  (Microsoft Entra), with no password (docs/azure.md, "Database sign-in with Microsoft Entra").

  Makes the database user of the identity, under the name the application's DATABASE_URL gives it
  (mssql://wansurvey_app@<server>.database.windows.net:1433/wansurvey?authentication=managed-identity),
  with the schema as default schema. The user is tied to the identity by its client id (WITH SID
  ... TYPE = E), so its name can be any name the migrations accept (letters, digits and underscores:
  the identity's own name, wansurvey-id, has a hyphen) and nobody needs the Directory Readers role.
  It gets no role and no permission here: the migrations grant it what the restricted application
  user may do (table by table, under row-level security), exactly as for a user with a password.
  So migrate afterwards with DATABASE_MANAGE_USERS=false (the migrations then check that the user
  exists with the right default schema, and grant).

  Azure SQL Database only (WITH SID and TYPE for an Entra principal). Run it in the application's
  database, signed in as the server's Microsoft Entra administrator (or a member of its group).
  Safe to repeat: an existing user of that name is only given the default schema again.

  The identity's client id: output identityClientId of infra/azure/main.bicep, or
  az identity show -g <group> -n <name>-id --query clientId.
  To move from a user with a password of the same name: DROP USER it first (05-drop-users.sql
  refuses the read/write user), run this, then migrate: its grants are made again by the
  migrations.
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;

-- Write these values:
DECLARE @schema sysname = N'dbo';
DECLARE @user sysname = N'wansurvey_app';
DECLARE @clientId nvarchar(36) = N'<<client id of the managed identity>>';

IF CAST(SERVERPROPERTY('EngineEdition') AS int) <> 5
  THROW 50001, 'This file is for Azure SQL Database.', 1;
IF @user = N'' OR @user LIKE N'%[^A-Za-z0-9_]%' OR @user LIKE N'[0-9]%'
  THROW 50001, '@user: letters, digits and underscores, not starting with a digit.', 1;
IF TRY_CONVERT(uniqueidentifier, @clientId) IS NULL
  THROW 50001, 'Write the client id of the managed identity in the DECLARE line at the top of the file.', 1;
IF SCHEMA_ID(@schema) IS NULL
  THROW 50001, 'The schema does not exist yet: run 01-create-database.sql (or the migrations'' first steps) first.', 1;

DECLARE @sid varbinary(16) = CONVERT(varbinary(16), CONVERT(uniqueidentifier, @clientId));
DECLARE @pid int = DATABASE_PRINCIPAL_ID(@user), @msg nvarchar(2048), @sql nvarchar(max);
IF @pid IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE principal_id = @pid AND type = 'E' AND sid = @sid)
BEGIN
  SET @msg = N'The user ' + @user + N' exists and is not this identity (a user with a password, or another principal): DROP USER it first.';
  THROW 50001, @msg, 1;
END;
IF @pid IS NULL
  SET @sql = N'CREATE USER ' + QUOTENAME(@user) + N' WITH SID = ' + CONVERT(nvarchar(max), @sid, 1)
    + N', TYPE = E, DEFAULT_SCHEMA = ' + QUOTENAME(@schema);
ELSE
  SET @sql = N'ALTER USER ' + QUOTENAME(@user) + N' WITH DEFAULT_SCHEMA = ' + QUOTENAME(@schema);
EXEC (@sql);
PRINT N'User ' + @user + N' (Microsoft Entra, client id ' + @clientId + N') ready; now migrate with DATABASE_MANAGE_USERS=false.';
