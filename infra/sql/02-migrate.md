# Step 2: apply the migrations, with the names you choose

With the database and its owner made (step 1: `01-create-database.sql` for a new database, or
`01-existing-database.sql` for one that already exists, which creates nothing and adds the tables
in their own schema beside whatever is there), the application makes the **schema**, its tables,
the security policy, the grants, the **application user** and, if you ask for one, a **read-only
user**, with the owner login. Everything you name is in settings:

| Setting                 | What it is                                                                                                                    | Default  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------- |
| `DATABASE_ADMIN_URL`    | the owner of step 1 (used only to migrate and to make the first administrator)                                                | none     |
| `DATABASE_URL`          | the application: **its user name and password are the ones the migration creates**                                            | required |
| `DATABASE_SCHEMA`       | the schema of everything: tables, views, procedures, functions and the security policy (nothing is made in any other schema)  | `dbo`    |
| `DATABASE_READONLY_URL` | optional: a user that reads only the analysis model without personal data (`bi_lector_` views), name and password in this URL | none     |

```
DATABASE_ADMIN_URL="mssql://survey_owner:<OwnerPassword>@<server>:1433/survey_prod"
DATABASE_URL="mssql://survey_rw:<RwPassword>@<server>:1433/survey_prod"
DATABASE_READONLY_URL="mssql://survey_ro:<RoPassword>@<server>:1433/survey_prod"
DATABASE_SCHEMA=survey
node dist/db/mssql/migrate.js  # in the API image; from the repository: pnpm --filter @wansurvey/api db:migrate
```

The connection is encrypted and the server's certificate checked (the default). Never add
`trustServerCertificate=true` in production: anyone between the app and the server could then read
the passwords and the data; it is only for a local SQL Server with a self-made certificate
(development and tests), and the API warns at start if a production URL has it.

(The application also runs the migrations when it starts, if `DATABASE_ADMIN_URL` is set, and then
forgets that connection: the running app keeps only `DATABASE_URL`. Running them as a separate step
and leaving `DATABASE_ADMIN_URL` out of the app's settings is safer still.)

## Reads that do not wait for writers

After the migrations (outside their transaction, since `ALTER DATABASE … SET` cannot run inside one),
the application turns `READ_COMMITTED_SNAPSHOT` on if it is off and the owner may (ALTER on the
database), so reads do not wait for the locks of the nightly retention or a large import. Azure SQL
Database has it on already; on SQL Server and Managed Instance it starts off. It uses
`WITH ROLLBACK IMMEDIATE`, once: the transactions other sessions have open in the database at that
moment are rolled back and their connections closed (idle connections are left alone). Without the
permission it only logs a warning. With the `db:script` files, or to choose the moment (before a
deploy, at a quiet time), run [`07-read-committed-snapshot.sql`](07-read-committed-snapshot.sql)
yourself (safe to repeat).
`01-create-database.sql` turns it on in the database it creates; `01-existing-database.sql` does not
touch it. It is a setting of the whole database: if other applications share it, check them first.

## The SQL users: server logins, no containment

Nothing in these scripts or in the migrations needs or turns on `contained database authentication`
or `CONTAINMENT = PARTIAL`: the database is an ordinary one.

- **SQL Server and Azure SQL Managed Instance**: each user (the application's and the reader) is
  made from a **server login of the same name**:
  `CREATE LOGIN [x] WITH PASSWORD = …, CHECK_POLICY = ON, DEFAULT_DATABASE = [<database>]` (or, if
  the login exists, `ALTER LOGIN [x] WITH PASSWORD = …` to set the password of the URL), then `CREATE USER [x] FOR LOGIN [x] WITH DEFAULT_SCHEMA = [<schema>]` (or
  `ALTER USER … WITH DEFAULT_SCHEMA`). The user name in `DATABASE_URL` / `DATABASE_READONLY_URL` is the
  login. Making or changing a login needs the **server permission `ALTER ANY LOGIN`** (or the role
  `securityadmin`): `01-create-database.sql` and `01-existing-database.sql` grant it to the owner
  (`@OwnerCanMakeLogins = 1`). Without it the migration stops before doing anything, with a message
  that names the permission and the way out: the DBA makes the logins and users
  ([`DATABASE_MANAGE_USERS=false`](#when-the-dba-makes-the-users-database_manage_usersfalse)).
  - A user of that name that already exists **for another login, or orphaned** (its login gone, as
    after a restore on another server), is tied to the login of its name with
    `ALTER USER [x] WITH LOGIN = [x]`: it keeps its grants. A user **without login**
    (`WITHOUT LOGIN`) cannot be tied to one: the migration says so (drop it and run again).
  - A login of that name that has a **server role or a server permission**, or is not a SQL login, is
    never changed (its password is not reset): choose another name. Nor is a login that is already
    another user of the database (for example its owner).
  - A **disabled** login is refused (the application could not sign in); a login locked out by the
    password policy is unlocked when its password is set.
  - Logins belong to the **server**: two installations on one server need different user names (or
    the same password in both URLs, since each migration sets the login's password).
  - `ALTER ANY LOGIN` is a broad permission: its holder can make logins and change the password of
    any login that is not `sysadmin` (or `CONTROL SERVER`). The migrations need it at **every** run
    with `DATABASE_MANAGE_USERS=true`, because each run sets the passwords of the URLs (SQL Server does
    not let it read a password to compare). If your DBA will not grant it, or wants it revoked after
    the installation, use `DATABASE_MANAGE_USERS=false`: the owner then needs no server permission,
    and a password is changed by the DBA (`03-users.sql`).
- **Azure SQL Database**: logins can only be made in `master`, not from the application's database,
  so there the users are **contained users** (`CREATE USER [x] WITH PASSWORD = …`), which Azure SQL
  Database supports with no setting at all. Nothing about containment is touched there either.
- **Installations made by an earlier release**, whose users are contained users: a user that already
  exists as a contained user (`authentication_type = DATABASE`) **stays one**; the migrations and
  `03-users.sql` only set its password and default schema, as before, and need no login and no server
  permission. The database stays partially contained as it was (nothing turns it off). To move to
  logins, see [From contained users to logins](#from-contained-users-to-logins-optional).

What each step needs now:

| Step                                                                   | Who runs it               | Server permission                       |
| ---------------------------------------------------------------------- | ------------------------- | --------------------------------------- |
| `01-create-database.sql`, `01-existing-database.sql`                   | sysadmin (the DBA)        | create databases and logins, grant      |
| Migrations / `db:script --part tables` and `migrations`                | the owner of the database | none                                    |
| Users by the migrations (`DATABASE_MANAGE_USERS=true`), `--part users` | the owner                 | `ALTER ANY LOGIN` (SQL Server, MI)      |
| Users by the DBA (`DATABASE_MANAGE_USERS=false`, `--users-by-dba`)     | the owner, after the DBA  | none (the DBA: `ALTER ANY LOGIN`)       |
| `03-users.sql`                                                         | the owner or the DBA      | `ALTER ANY LOGIN` (SQL Server, MI)      |
| `04-check-permissions.sql`                                             | the owner                 | none                                    |
| `05-drop-users.sql`                                                    | the owner or the DBA      | `ALTER ANY LOGIN` to drop the login too |
| `06-initial-admin.sql`                                                 | the owner or the DBA      | none                                    |
| `08-entra-app-user.sql` (Azure SQL Database)                           | the Entra administrator   | none                                    |

On Azure SQL Database no step needs a server permission (contained users).

Names are letters, digits and underscores. **Choose the schema and the user name before the first
migration and keep them**: the migrations are recorded as applied, and a later change of schema or
user would find the objects where they were. The passwords can change at any time: the next
migration run sets the new one from the URL.

What the users may do, checked on SQL Server 2022:

- **Application** (`DATABASE_URL`): no role; only what the migrations grant, table by table and procedure
  by procedure; under row-level security by organisation (without an organisation in context it sees no
  row); it cannot create or alter anything and cannot change the audit log.
- **Reader** (`DATABASE_READONLY_URL`): `SELECT` on the views of the analysis model made for it
  (`bi_lector_*`, filled by the application on a schedule, without the answers to personal questions, the
  sample, positions or notes); explicit `DENY` of `SELECT` on every other table and view, the model's own
  `bi_` tables included, and of `INSERT`, `UPDATE`, `DELETE`, `EXECUTE` and `ALTER` on the schema, so a later
  broad grant to a role cannot open them (see `docs/bi.md`).

## When the DBA makes the users (`DATABASE_MANAGE_USERS=false`)

If the users are the DBA's to make (for example because the owner may not have `ALTER ANY LOGIN`),
set `DATABASE_MANAGE_USERS=false`. The migrations then make **only the schema and the tables, and
grant the permissions** to the users that already exist; they create no login or user, change no
password and touch no server setting (so the owner needs no server permission at all). The
passwords stay out of the application's settings for the migration (the URLs still carry the user
names).

1. The DBA makes the two logins and users, with the schema as default schema: `03-users.sql` run by
   the DBA does it (logins and users for them; contained users on Azure SQL Database), or by hand:

   ```sql
   -- in master
   CREATE LOGIN [survey_rw] WITH PASSWORD = '<RwPassword>', CHECK_POLICY = ON, DEFAULT_DATABASE = [survey_prod];
   CREATE LOGIN [survey_ro] WITH PASSWORD = '<RoPassword>', CHECK_POLICY = ON, DEFAULT_DATABASE = [survey_prod];
   -- in the database
   CREATE USER [survey_rw] FOR LOGIN [survey_rw] WITH DEFAULT_SCHEMA = [survey];
   CREATE USER [survey_ro] FOR LOGIN [survey_ro] WITH DEFAULT_SCHEMA = [survey];
   ```

   Any kind of user works (a user from a Windows or Entra login too, if the application can sign in
   as it). The schema need not exist yet; the migrations make it.

2. The login in `DATABASE_ADMIN_URL` must be the **owner of the database** (it is `dbo` in it: see
   `01-existing-database.sql`, with `@owner = N'keep'` to use the current owner, or nothing at all if
   it is already). It needs no server permission: leave `@OwnerCanMakeLogins` at 0 in step 1.
3. Migrate with `DATABASE_ADMIN_URL` (the owner), `DATABASE_URL` and `DATABASE_READONLY_URL` (the
   user names), `DATABASE_SCHEMA` and `DATABASE_MANAGE_USERS=false`. It stops with a clear message if a
   user does not exist or its default schema is not the schema.
4. `04-check-permissions.sql` to check what was granted.
5. Without `DATABASE_ADMIN_URL` in the application, on a new installation: `06-initial-admin.sql` (the
   first organisation and its administrator, as `INITIAL_ADMIN_USER` would make them).

## The installation wizard (no `DATABASE_URL` yet)

While `DATABASE_URL` is not set, the application does not stop: it runs **only a wizard**, and every
page of the web app leads to `/setup`. It asks for what is not secret: the SQL Server address (with the port only if it is not the default: `host` or `host:1434`), the database, the schema, and the names of the owner, the read/write user and the read-only
user (never a password). It answers with:

1. the script that creates the structure (schema, tables, views, procedures and row-level security, as plain `CREATE` statements, with no history of migrations; one transaction);
2. the script that creates the users and grants the permissions (or only checks the users, if the
   DBA makes them), which asks for the passwords in `DECLARE` lines at its top, that you fill in before running it;
3. only if some migration is newer than that structure, a script with those migrations;
4. the settings to put in the environment (`DATABASE_URL` and the others, with `<password>` where the
   password goes).

Run (1), then (2) and set the environment (passwords in a vault); with `DATABASE_URL` set the wizard
is gone after a restart. It writes nothing and connects to nothing; what it returns is the same as
`db:script --part tables` and `--part users`, which you can run yourself.

### The wizard while the database is not ready

The wizard also runs when `DATABASE_URL` **is** set but the database cannot be used yet: with nobody to
migrate (no `DATABASE_ADMIN_URL`), or when the owner's migrations fail at start (the server cannot be
reached, the owner is refused, for example because the database does not exist yet, or a migration
fails: the error is in the log). In that last case it retries the migrations every 10 seconds. It then shows where the installation stands, seen with the
application's own user: the server answers; the user can sign in (script 2 makes it); the user can
read the tables (scripts 1 and 2). It asks again every 10 seconds (and with "Check again"), and when
everything is ready it **starts the application by itself, with no restart**; the page then goes to
the sign-in. Nothing is written by the check, and it publishes no name, address or user. The worker
process, with no `DATABASE_URL`, waits instead of failing. With `DATABASE_ADMIN_URL` set and working, the
application migrates at start and runs, as before. A wrong configuration (a missing required setting)
still stops the process with its message: that is not the state of the database.

## SQL files instead of running the application's migration (`db:script`)

If your DBA wants to read and run files, generate them with your names already in (from the
repository; nothing connects to a database). A new installation does **not** replay the history of
migrations: it takes the **baseline** (`apps/api/mssql/baseline.sql`), the structure that the
migrations leave, written as plain `CREATE` statements. Three files, in this order:

```
pnpm --filter @wansurvey/api db:script --schema survey --app-user survey_rw --readonly-user survey_ro \
    [--users-by-dba] --part tables  --out 1-tables.sql       # (1) the schema and the whole structure
pnpm --filter @wansurvey/api db:script ... --part users      --out 2-users.sql        # (2) the users and the permissions
pnpm --filter @wansurvey/api db:script ... --part migrations --out 3-migrations.sql   # (3) only if some are newer
```

(`--part all` makes one file with all of it.) The names default to `DATABASE_SCHEMA` and to the users in
`DATABASE_URL` and `DATABASE_READONLY_URL`; `--users-by-dba` is also `DATABASE_MANAGE_USERS=false`. Run each
as the owner of the database, with any T-SQL client (SSMS, Azure Data Studio, the query editor of
the Azure portal, `sqlcmd -i` as well): each file is **plain T-SQL**, one batch with no `GO` and no
`sqlcmd` variables, so it runs the same everywhere. In `2-users.sql` (unless `--users-by-dba`) write the
passwords in the `DECLARE @AppPassword` / `@ReaderPassword` lines at the top before running it; the
file refuses to run while a placeholder is still there. The `01-…` and `03-…` to `05-…` scripts of this
folder work the same way: the values to write are in the `DECLARE` lines at their top.

- **(1) The structure** is one transaction: if a statement fails nothing is kept, and it refuses to run
  twice. It records what the baseline covers in `<schema>.__migrations`.
- **(2) The users and permissions** needs (1), and can be run again (to change a password, or to grant
  the read-only user the tables a later migration added).
- **(3) The migrations** are only the ones **newer than the baseline**: when the repository has none,
  `--part migrations` says there is nothing to do and the wizard does not offer it. It has its own
  permissions, needs (1) and (2), and refuses to run twice. A database made before the baseline, or by
  an older release, is brought up to date with `--from <number>` (the first migration it lacks): it
  checks that the database is at the one before.

The baseline is regenerated at each release (`docs/releasing.md`) with `db:baseline`, and a test checks
that a database made from it equals one made by replaying the migrations (tables, columns in order,
constraints, indexes, views, procedures, triggers, security policies, permissions and the data it
fills). The application, when it runs the migrations itself (`DATABASE_ADMIN_URL`), takes the same
baseline on a new database. Do not mix files and the application's migration on one database unless
you know which migrations each applied (both use `__migrations`).

### A clean slate (`--reset`)

When a database is in a state the migrations cannot fix (a migration left half way, objects changed
by hand, an old installation with the `bi` and `rls` schemas) and its data can go, make it again from
nothing with one file:

```
pnpm --filter @wansurvey/api db:script --schema survey --app-user survey_rw --readonly-user survey_ro \
    --reset --out reset.sql            # --part all (default) or --part tables
```

In one transaction it **drops every table, view, procedure, function and security policy that
WanSurvey makes** in the schema (the names come from the migrations and the baseline, those of
objects that later migrations dropped or renamed included), **with all their data**, and the record of
migrations; the objects of the old `bi` and `rls` schemas of an older installation too, and those two
schemas if they are left empty. Then it makes the structure, the users and the permissions as the
file without `--reset` does. Nothing else in the database is touched: tables of another application
in the same schema stay, and the users and logins are kept (their passwords are set again from the
`DECLARE` lines).

- Write the name of the database in the `DECLARE @ConfirmDatabase` line at the top: the file refuses to
  run in any other database.
- It refuses a schema with no `__migrations` table that has tables of the same names: they may be
  another application's.
- If anything fails, nothing is dropped. It can be run again: each run starts from empty.
- Make a backup first. Then sign in again: the organisations, people and the first administrator are
  gone too (`INITIAL_ADMIN_USER`, or `06-initial-admin.sql`).

## Scripts to make and check the users by hand

Optional, for a DBA who wants to make the users and verify them (run them as the owner, in the
database; the usage is at the top of each file). They do what the migrations do for the users, and
are safe to repeat:

- `03-users.sql`: makes or updates the schema, the logins (`CREATE LOGIN`, or `ALTER LOGIN` to change a
  password) and the read/write and read-only users for them (default schema, the reader's
  `GRANT`/`DENY`); contained users on Azure SQL Database, and a contained user already there stays one.
  Run by the owner with `ALTER ANY LOGIN`, or by the DBA. The tables' grants of the read/write user
  come from the migrations, never from here.
- `04-check-permissions.sql`: changes nothing; lists the users (with the server login each is for),
  roles and permissions and checks the
  least-privilege rules (no role, nothing on schemas, no write on the audit log; the reader sees only
  the `bi_` objects). It fails with a `FAIL` line if a permission was changed outside the migrations.
- `08-entra-app-user.sql`: on Azure SQL Database, makes the read/write user for the app's managed
  identity instead of one with a password (`CREATE USER … WITH SID = <client id>, TYPE = E`), so the
  app signs in with Microsoft Entra (`DATABASE_URL=mssql://wansurvey_app@<server>/wansurvey?authentication=managed-identity`,
  [`docs/azure.md`](../../docs/azure.md#database-sign-in-with-microsoft-entra)). Run by the server's
  Entra administrator; then migrate with `DATABASE_MANAGE_USERS=false`, which grants it as any
  read/write user.
- `05-drop-users.sql`: removes a user (to retire the reader) and its server login of the same name;
  refuses the read/write user. **A login belongs to the server**: it is kept if it is also a user of
  another database, has a server role or permission, or when you say so (`@dropLogin = 0`).

The seed of demonstration data (`pnpm db:seed`, `pnpm db:seed-demo`) and the load-test setup work in
the schema in `DATABASE_SCHEMA`: export it, with `DATABASE_ADMIN_URL`, when you run them.

## From contained users to logins (optional)

An installation made by an earlier release has contained users, and keeps working as it is: nothing
needs to change. To move it to logins (for example to turn containment off afterwards), a sysadmin
runs this in the database, once per user, with the application stopped. A contained user cannot be
tied to a login (`ALTER USER … WITH LOGIN` refuses it), so it makes the login, renames the contained
user, makes the user for the login with the same default schema and the same grants and denials,
and drops the old one; all or nothing.

```sql
SET XACT_ABORT ON;
DECLARE @u sysname = N'survey_rw';                         -- the user (and login) name
DECLARE @pw nvarchar(128) = N'<password of DATABASE_URL>';  -- the password the application uses

DECLARE @db sysname = DB_NAME(), @old sysname = @u + N'_contained', @schema sysname, @sql nvarchar(max);
SELECT @schema = default_schema_name FROM sys.database_principals WHERE name = @u AND authentication_type = 2;
IF @schema IS NULL THROW 50001, 'Not a contained user of this database.', 1;
IF SUSER_ID(@u) IS NOT NULL THROW 50001, 'A login of that name exists already.', 1;
SET @sql = N'CREATE LOGIN ' + QUOTENAME(@u) + N' WITH PASSWORD = ' + QUOTENAME(@pw, '''')
  + N', CHECK_POLICY = ON, DEFAULT_DATABASE = ' + QUOTENAME(@db) + N';'
  + N' ALTER USER ' + QUOTENAME(@u) + N' WITH NAME = ' + QUOTENAME(@old) + N';'
  + N' CREATE USER ' + QUOTENAME(@u) + N' FOR LOGIN ' + QUOTENAME(@u) + N' WITH DEFAULT_SCHEMA = ' + QUOTENAME(@schema) + N';';
-- The same grants and denials, on the database, the schemas, the objects and their columns.
SELECT @sql += NCHAR(10) + CASE p.state WHEN 'D' THEN N'DENY ' ELSE N'GRANT ' END + p.permission_name COLLATE DATABASE_DEFAULT
  + CASE p.class WHEN 0 THEN N'' ELSE N' ON ' END
  + CASE p.class WHEN 0 THEN N'' WHEN 3 THEN N'SCHEMA::' + QUOTENAME(SCHEMA_NAME(p.major_id))
      ELSE N'OBJECT::' + QUOTENAME(OBJECT_SCHEMA_NAME(p.major_id)) + N'.' + QUOTENAME(OBJECT_NAME(p.major_id))
        + CASE WHEN p.minor_id > 0 THEN N' (' + QUOTENAME(COL_NAME(p.major_id, p.minor_id)) + N')' ELSE N'' END END
  + N' TO ' + QUOTENAME(@u) + CASE p.state WHEN 'W' THEN N' WITH GRANT OPTION' ELSE N'' END + N';'
FROM sys.database_permissions p
WHERE p.grantee_principal_id = DATABASE_PRINCIPAL_ID(@u) AND p.class IN (0, 1, 3)
  AND NOT (p.class = 0 AND p.permission_name = 'CONNECT');
SET @sql += NCHAR(10) + N'DROP USER ' + QUOTENAME(@old) + N';';
BEGIN TRANSACTION;
EXEC (@sql);
COMMIT;
PRINT N'Done: ' + @u + N' is now the user of the login ' + @u + N'.';
```

The URL of the application does not change (same name, same password). When no contained user is
left (`SELECT name FROM sys.database_principals WHERE authentication_type = 2` is empty) the database
can be made ordinary again with `ALTER DATABASE [survey_prod] SET CONTAINMENT = NONE`, and
`contained database authentication` turned off if no other database needs it. Then check with
`04-check-permissions.sql`.
