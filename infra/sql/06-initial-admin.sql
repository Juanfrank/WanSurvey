/*
  WanSurvey, step 4 when the application has no DATABASE_ADMIN_URL: the first organisation and its
  administrator. Run it in the database, as the OWNER (dbo) or as the DBA, AFTER the migrations
  (02-migrate.md), and only on a new installation.

  The application does the same at startup from INITIAL_ADMIN_USER, but only when it has the
  owner's connection (DATABASE_ADMIN_URL): with the users made by the DBA it cannot, and the
  sign-in with Microsoft answers "sso_not_configured" because there is no organisation yet.

  Plain T-SQL, for any client: write the values below and run the whole file.
    @schema     DATABASE_SCHEMA (the schema of the tables; dbo if you did not choose one)
    @upn        the user principal name in Entra ID of the first administrator (as INITIAL_ADMIN_USER)
    @entraTenant  ENTRA_TENANT_ID (the directory id, a GUID)
    @clientId     ENTRA_CLIENT_ID (the app registration's client id, a GUID)
  The organisation is named after the UPN's domain, with Microsoft sign-in on for that domain; the
  person becomes its owner and their first Microsoft sign-in activates the account (no password).
  It does nothing when the person already exists, and refuses when there are organisations already.
  Run it again safely. Then remove INITIAL_ADMIN_USER from the application's settings, if set.
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;
-- What the tables' indexes need (sqlcmd starts with QUOTED_IDENTIFIER off).
SET ANSI_NULLS, ANSI_PADDING, ANSI_WARNINGS, ARITHABORT, CONCAT_NULL_YIELDS_NULL, QUOTED_IDENTIFIER ON;
SET NUMERIC_ROUNDABORT OFF;

DECLARE @schema sysname = N'dbo';
DECLARE @upn nvarchar(450) = N'ana@agency.org';
DECLARE @entraTenant nvarchar(450) = N'00000000-0000-0000-0000-000000000000';
DECLARE @clientId nvarchar(450) = N'00000000-0000-0000-0000-000000000000';

-- (Row-level security lets the owner see every organisation; anyone else would see none.)
IF USER_NAME() <> N'dbo' THROW 50001, 'Run it as the owner of the database (dbo), or as a sysadmin.', 1;
IF OBJECT_ID(QUOTENAME(@schema) + N'.tenants', N'U') IS NULL
  THROW 50001, 'No tables in that schema: write DATABASE_SCHEMA in @schema, or run the migrations first (02-migrate.md).', 1;
DECLARE @s nvarchar(300) = QUOTENAME(@schema), @q nvarchar(max), @found bit;

SET @upn = LOWER(LTRIM(RTRIM(@upn)));
SET @entraTenant = LOWER(LTRIM(RTRIM(@entraTenant)));
SET @clientId = LOWER(LTRIM(RTRIM(@clientId)));
IF @upn NOT LIKE N'_%@_%._%' OR @upn LIKE N'% %' THROW 50001, 'Write the UPN, such as ana@agency.org.', 1;
IF TRY_CAST(@entraTenant AS uniqueidentifier) IS NULL OR TRY_CAST(@clientId AS uniqueidentifier) IS NULL
   OR @entraTenant = N'00000000-0000-0000-0000-000000000000' OR @clientId = N'00000000-0000-0000-0000-000000000000'
  THROW 50001, 'Write ENTRA_TENANT_ID and ENTRA_CLIENT_ID (GUIDs) as in the application''s settings.', 1;

DECLARE @domain nvarchar(450) = SUBSTRING(@upn, LEN(@upn) - CHARINDEX(N'@', REVERSE(@upn)) + 2, 450);
-- The slug as the application makes it: lowercase letters and digits, the rest as single dashes.
DECLARE @slug nvarchar(450) = N'', @i int = 1, @c nchar(1);
WHILE @i <= LEN(@domain)
BEGIN
  SET @c = SUBSTRING(@domain, @i, 1);
  IF @c LIKE N'[a-z0-9]' COLLATE Latin1_General_BIN SET @slug += @c;
  ELSE IF RIGHT(@slug, 1) <> N'-' SET @slug += N'-';
  SET @i += 1;
END;
WHILE LEFT(@slug, 1) = N'-' SET @slug = STUFF(@slug, 1, 1, N'');
WHILE RIGHT(@slug, 1) = N'-' SET @slug = LEFT(@slug, LEN(@slug) - 1);
SET @slug = LEFT(@slug, 60);
IF @slug = N'' SET @slug = N'main';

BEGIN TRAN;
SET @q = N'SELECT @f = CASE WHEN EXISTS (SELECT 1 FROM ' + @s + N'.users WHERE email = @upn) THEN 1 ELSE 0 END';
EXEC sp_executesql @q, N'@upn nvarchar(450), @f bit OUTPUT', @upn, @found OUTPUT;
IF @found = 1
BEGIN
  PRINT N'The person ' + @upn + N' already exists: nothing to do.';
  COMMIT;
  RETURN;
END;
SET @q = N'SELECT @f = CASE WHEN EXISTS (SELECT 1 FROM ' + @s + N'.tenants WITH (UPDLOCK, HOLDLOCK)) THEN 1 ELSE 0 END';
EXEC sp_executesql @q, N'@f bit OUTPUT', @found OUTPUT;
IF @found = 1
BEGIN
  ROLLBACK;
  THROW 50001, 'The installation already has organisations: add the person from the application instead.', 1;
END;

DECLARE @tenantId uniqueidentifier = NEWID(), @userId uniqueidentifier = NEWID();
SET @q = N'INSERT INTO ' + @s + N'.tenants (id, name, slug) VALUES (@tenantId, @domain, @slug);
INSERT INTO ' + @s + N'.tenant_sso (tenant_id, entra_tenant_id, client_id, client_secret_enc, enabled, allowed_domains)
  VALUES (@tenantId, @entraTenant, @clientId, NULL, 1, N''["'' + STRING_ESCAPE(@domain, ''json'') + N''"]'');
INSERT INTO ' + @s + N'.users (id, email, name, status, password_hash) VALUES (@userId, @upn, @upn, N''pending'', NULL);
INSERT INTO ' + @s + N'.tenant_members (id, tenant_id, user_id, status) VALUES (NEWID(), @tenantId, @userId, N''invited'');
INSERT INTO ' + @s + N'.memberships (id, tenant_id, user_id, role) VALUES (NEWID(), @tenantId, @userId, N''owner'');';
EXEC sp_executesql @q,
  N'@tenantId uniqueidentifier, @userId uniqueidentifier, @domain nvarchar(450), @slug nvarchar(450), @upn nvarchar(450), @entraTenant nvarchar(450), @clientId nvarchar(450)',
  @tenantId, @userId, @domain, @slug, @upn, @entraTenant, @clientId;
COMMIT;
PRINT N'Organisation ' + @domain + N' and its owner ' + @upn + N' created: sign in with Microsoft.';
