import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { must } from '@wansurvey/schema';
import { sql, type Kysely } from 'kysely';
import { createMssqlDb, mssqlAuthentication, parseMssqlUrl } from './connection.js';
import { byCode } from '../../common/sort.js';
import { log } from '../../common/log.js';
import { sqlNumber } from '../common.js';

/** The names the migrations were written with: the default of the schema and the application user. */
export const APP_USER = 'wansurvey_app';
export const DEFAULT_SCHEMA = 'dbo';

/** A name that is safe to put in SQL as it is: letters, digits and underscores, not starting with a digit. */
export function sqlName(what: string, name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name))
    throw new Error(`${what} must be letters, digits and underscores (got "${name}")`);
  return name;
}

/**
 * A migration batch written for schema `dbo` and user `wansurvey_app`, for the schema and user
 * names chosen. The owner stays `dbo` (the database owner): the security policy lets it through
 * and the owner procedures run as it.
 *
 * Everything lives in the one schema chosen: what the migrations name `bi.x` (the analysis model)
 * and `rls.x` (the row-level security) is `<schema>.bi_x` and `<schema>.rls_x`, and the two extra
 * schemas are not made (an empty string: nothing to run).
 */
export function withNames(batch: string, names: { schema: string; appUser: string }): string {
  let out = batch;
  const code = out
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--.*$/gm, '')
    .trim();
  if (/^CREATE\s+SCHEMA\s+(bi|rls)(\s+AUTHORIZATION\s+dbo)?\s*;?$/i.test(code)) return '';
  // A renamed object of the model keeps the prefix: sp_rename N'bi.a', N'b' makes bi_b.
  out = out.replace(/(sp_rename\s+N')bi\.(\w+)(',\s*N')(\w+)(')/gi, '$1dbo.bi_$2$3bi_$4$5');
  out = out
    .replace(/\bbi\.(?=[A-Za-z_[])/g, 'dbo.bi_')
    .replace(/\brls\.(?=[A-Za-z_[])/g, 'dbo.rls_');
  if (names.schema !== DEFAULT_SCHEMA)
    out = out.replace(/\bdbo\.(?=[A-Za-z_[])/g, `${names.schema}.`);
  if (names.appUser !== APP_USER) out = out.replace(/\bwansurvey_app\b/g, names.appUser);
  return out;
}

const IDENT = '[A-Za-z_][A-Za-z0-9_]*';

/** The tables the migrations make in the default schema (the ones of the application, not `bi`). */
export function tablesOf(files: { batches: string[] }[]): Set<string> {
  const names = new Set<string>();
  const re = new RegExp(`CREATE\\s+TABLE\\s+(?:dbo\\.)?(${IDENT})(?![\\w.])`, 'gi');
  // The model's tables (`CREATE TABLE bi.x`) are `bi_x` in the one schema.
  const model = new RegExp(`CREATE\\s+TABLE\\s+bi\\.(${IDENT})(?![\\w.])`, 'gi');
  for (const f of files)
    for (const b of f.batches) {
      for (const [, name] of b.matchAll(re)) names.add(must(name, 'a table name').toLowerCase());
      for (const [, name] of b.matchAll(model))
        names.add(`bi_${must(name, 'a table name').toLowerCase()}`);
    }
  return names;
}

/**
 * Names the schema in the places of a migration where a table is expected and none is given (the
 * owner who runs it has `dbo` as its default schema, whatever the application user's is): only
 * for the tables the migrations make, and only after the words that take a table.
 */
export function qualifyTables(batch: string, tables: Set<string>, schema: string): string {
  const name = `(${IDENT})(?![\\w.(])`;
  const after = [
    'CREATE\\s+TABLE',
    'ALTER\\s+TABLE',
    'DROP\\s+TABLE',
    'TRUNCATE\\s+TABLE',
    'INSERT\\s+INTO',
    'DELETE\\s+FROM',
    'DELETE',
    'UPDATE(?:\\s+TOP\\s*\\([^)]*\\))?',
    'FROM',
    'JOIN',
    'REFERENCES',
    'MERGE(?:\\s+INTO)?',
    'USING',
    'CREATE\\s+(?:UNIQUE\\s+)?(?:(?:NON)?CLUSTERED\\s+)?INDEX\\s+\\S+\\s+ON',
    'DROP\\s+INDEX\\s+\\S+\\s+ON',
    'CREATE\\s+TRIGGER\\s+\\S+\\s+ON',
    'GRANT\\s+[A-Z, ]+\\s+ON',
  ];
  const re = new RegExp(`\\b(${after.join('|')})(\\s+)${name}`, 'gi');
  // A trigger is looked up by name in the default schema, which is not the schema of its table.
  const triggers = new RegExp(
    `\\b((?:CREATE|ALTER|DROP)\\s+TRIGGER)(\\s+)(${IDENT})(?![\\w.])`,
    'gi',
  );
  batch = batch.replace(
    triggers,
    (_w, kw: string, space: string, ident: string) => `${kw}${space}${schema}.${ident}`,
  );
  return batch.replace(re, (whole, kw: string, space: string, ident: string) =>
    tables.has(ident.toLowerCase()) ? `${kw}${space}${schema}.${ident}` : whole,
  );
}

/**
 * What the read-only user may do, all in the one schema: SELECT on the reader's views of the
 * analysis model (`bi_lector_*`, which leave out the answers to personal questions, the sample,
 * positions and notes), an explicit refusal of SELECT on every other table and view, the model's
 * own tables included (so a later broad grant to a role cannot open them), and no INSERT, UPDATE,
 * DELETE, EXECUTE or ALTER on the schema. Repeatable; run again after a migration adds tables or
 * views. A user who may see personal data is another user, granted the tables by the owner.
 */
export function readerStatements(schema: string, reader: string): string {
  const s = schema.replace(/'/g, "''");
  const r = reader.replace(/]/g, ']]');
  return `DECLARE @grants nvarchar(max) = N'';
SELECT @grants += CASE WHEN o.name LIKE N'bi[_]lector[_]%' AND o.type = 'V' THEN N'GRANT' ELSE N'DENY' END
    + N' SELECT ON ' + QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name) + N' TO [${r}];' + NCHAR(10)
  FROM sys.objects o WHERE o.schema_id = SCHEMA_ID(N'${s}') AND o.type IN ('U', 'V') AND o.is_ms_shipped = 0;
SET @grants += N'DENY INSERT, UPDATE, DELETE, EXECUTE, ALTER ON SCHEMA::' + QUOTENAME(N'${s}') + N' TO [${r}];';
EXEC (@grants);`;
}

/**
 * The T-SQL that makes one SQL user of the application, or sets its password and default schema
 * again (run with `sp_executesql`: parameters `@u`, `@pw`, `@schema`). Nothing about the
 * containment of the database or the server settings is read or changed.
 *
 * - SQL Server and Azure SQL Managed Instance: a server **login** of the same name (made, or its
 *   password set) and a user **for that login** in the database, with the schema as default. It
 *   needs the server permission ALTER ANY LOGIN; without it, it stops and says so.
 * - Azure SQL Database (EngineEdition 5), where a login is made only in master: a **contained** user
 *   with a password, which needs no containment setting there.
 * - A user that is already a contained user (an installation made before this): left as it is, its
 *   password and default schema set as before, with no login and no server permission.
 *
 * A user of the same name tied to another login (or orphaned) is tied to the login of its name
 * (ALTER USER … WITH LOGIN), keeping its grants. A login that has a server role or permission, or is
 * not a SQL login, is never changed here; nor a login that is already another user of the database.
 */
const USER_SQL = `DECLARE @sql nvarchar(max), @msg nvarchar(2048), @pid int = DATABASE_PRINCIPAL_ID(@u), @auth int,
  @usid varbinary(85), @lsid varbinary(85), @lid int, @ltype char(1);
IF @pw IS NULL OR DATALENGTH(@pw) = 0 OR DATALENGTH(@pw) > 256 THROW 50004, N'A password of a SQL user must have 1 to 128 characters.', 1;
SELECT @auth = authentication_type, @usid = sid FROM sys.database_principals WHERE principal_id = @pid;
IF (@pid IS NOT NULL AND @auth = 2) OR CAST(SERVERPROPERTY('EngineEdition') AS int) = 5
BEGIN
  -- A contained user: the only kind on Azure SQL Database, and the kind of older installations.
  IF @pid IS NOT NULL AND @auth <> 2
  BEGIN
    SET @msg = N'The SQL user ' + @u + N' exists in this Azure SQL database but is not a contained user with a password, so its password cannot be set here: let the DBA manage the users (DATABASE_MANAGE_USERS=false, db:script --users-by-dba).';
    THROW 50004, @msg, 1;
  END;
  SET @sql = CASE WHEN @pid IS NULL THEN N'CREATE USER ' ELSE N'ALTER USER ' END + QUOTENAME(@u)
    + N' WITH PASSWORD = ' + QUOTENAME(@pw, '''') + N', DEFAULT_SCHEMA = ' + QUOTENAME(@schema);
  EXEC (@sql);
  RETURN;
END;
-- SQL Server and Managed Instance: a server login, and the user for it.
IF HAS_PERMS_BY_NAME(NULL, NULL, 'ALTER ANY LOGIN') <> 1
BEGIN
  SET @msg = N'The SQL user ' + @u + N' is made from a server login of the same name, and the login running this (' + SUSER_SNAME()
    + N') lacks the server permission ALTER ANY LOGIN to create that login or set its password. Either grant it (in master: GRANT ALTER ANY LOGIN TO '
    + QUOTENAME(SUSER_SNAME()) + N'), or let the DBA make the logins and users (infra/sql/03-users.sql) and set DATABASE_MANAGE_USERS=false (db:script --users-by-dba).';
  THROW 50004, @msg, 1;
END;
IF @pid IS NOT NULL AND @auth <> 1
BEGIN
  SET @msg = N'The SQL user ' + @u + N' exists in the database without a login and cannot be tied to one: drop it (infra/sql/05-drop-users.sql), or let the DBA manage the users (DATABASE_MANAGE_USERS=false).';
  THROW 50004, @msg, 1;
END;
SELECT @lid = principal_id, @lsid = sid, @ltype = type FROM sys.server_principals WHERE name = @u;
IF @lid IS NOT NULL AND (@ltype <> 'S'
  OR EXISTS (SELECT 1 FROM sys.server_role_members WHERE member_principal_id = @lid)
  OR EXISTS (SELECT 1 FROM sys.server_permissions WHERE grantee_principal_id = @lid AND state IN ('G', 'W') AND type <> 'COSQ'))
BEGIN
  SET @msg = N'The server login ' + @u + N' exists and is not a plain SQL login (it has a server role or permission, or is not a SQL login): it is not changed here. Choose another user name, or let the DBA make the users (DATABASE_MANAGE_USERS=false).';
  THROW 50004, @msg, 1;
END;
IF @lid IS NOT NULL AND EXISTS (SELECT 1 FROM sys.database_principals WHERE sid = @lsid AND name <> @u)
BEGIN
  SET @msg = N'The server login ' + @u + N' is already another user of this database ('
    + (SELECT TOP 1 name FROM sys.database_principals WHERE sid = @lsid AND name <> @u) + N'): choose another user name.';
  THROW 50004, @msg, 1;
END;
IF @lid IS NOT NULL AND EXISTS (SELECT 1 FROM sys.server_principals WHERE principal_id = @lid AND is_disabled = 1)
BEGIN
  SET @msg = N'The server login ' + @u + N' is disabled: the application could not sign in with it. Enable it (ALTER LOGIN ' + QUOTENAME(@u) + N' ENABLE) if it is this application''s, or choose another name.';
  THROW 50004, @msg, 1;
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
EXEC (@sql);`;

/**
 * One statement that makes the SQL user `user` with the default schema `schema` (see `USER_SQL`);
 * `password` is a T-SQL expression: a variable (`@AppPassword`) or a literal (`N'…'`).
 */
export function userStatement(user: string, schema: string, password: string): string {
  const lit = (v: string) => v.replace(/'/g, "''");
  return `EXEC sp_executesql N'${lit(USER_SQL)}',
  N'@u sysname, @pw nvarchar(4000), @schema sysname', @u = N'${lit(user)}', @pw = ${password}, @schema = N'${lit(schema)}';`;
}

/** A T-SQL string literal. */
export const nLiteral = (v: string) => `N'${v.replace(/'/g, "''")}'`;

export interface MigrationOptions {
  /** The schema the application's tables, procedures and views live in (default `dbo`). */
  schema?: string;
  /** `mssql://…` as the read-only user of the analysis model (schema `bi`); none by default. */
  readonlyUrl?: string;
  /**
   * false: the users already exist, made by the DBA; only the schema, the tables and the grants are
   * made (default: the `DATABASE_MANAGE_USERS` setting, else true).
   */
  manageUsers?: boolean;
  /** false: apply every migration, even on a new database (how the baseline is made). Default true. */
  baseline?: boolean;
}

/**
 * The user name and password of an `mssql://` URL, and whether it signs in with Microsoft Entra
 * (then the name is the database user the identity maps to, and there is no password).
 */
function credentialsOf(url: string): { userName: string; password: string; entra: boolean } {
  const entra = mssqlAuthentication(url) !== 'sql';
  const u = new URL(url);
  parseMssqlUrl(url); // the same checks as for a connection
  return {
    userName: decodeURIComponent(u.username),
    password: entra ? '' : decodeURIComponent(u.password),
    entra,
  };
}
const MIGRATIONS = fileURLToPath(new URL('../../../mssql', import.meta.url));
export const BASELINE_FILE = join(MIGRATIONS, 'baseline.sql');

/**
 * The baseline (see `baseline.ts`): the structure the migrations up to `covers` leave, as plain
 * statements, or null when there is none. A new database takes it instead of those migrations.
 */
export function loadBaseline(file = BASELINE_FILE): { covers: string[]; batches: string[] } | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const covers = /^-- covers: (.+)$/m.exec(text)?.[1]?.split(', ') ?? [];
  const batches = text
    .split('--> statement-breakpoint')
    .map((b) => b.replace(/^(--[^\n]*\n)+/, '').trim())
    .filter(Boolean);
  return covers.length ? { covers, batches } : null;
}

/** The T-SQL files in order, each cut into batches at `--> statement-breakpoint`. */
export function migrationFiles(dir = MIGRATIONS): { name: string; batches: string[] }[] {
  return readdirSync(dir)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort(byCode)
    .map((name) => ({
      name,
      batches: readFileSync(join(dir, name), 'utf8')
        .split('--> statement-breakpoint')
        .map((b) => b.trim())
        .filter(Boolean),
    }));
}

/** With the users made by the DBA: they must be there, with the schema as default, before granting. */
async function requireUsers(
  tx: Kysely<Record<string, never>>,
  schema: string,
  names: string[],
): Promise<void> {
  for (const n of names) {
    const r = await sql<{ s: string | null }>`SELECT default_schema_name AS s
      FROM sys.database_principals WHERE name = ${n} AND type IN ('S', 'U', 'E', 'X')`.execute(tx);
    if (!r.rows.length)
      throw new Error(
        `The SQL user ${n} does not exist in the database: DATABASE_MANAGE_USERS is false, so the DBA makes it (infra/sql/03-users.sql)`,
      );
    // The application writes no schema in its queries: its user finds the tables by its default
    // schema, which the DBA sets when making it.
    if (r.rows[0]?.s?.toLowerCase() !== schema.toLowerCase())
      throw new Error(
        `The SQL user ${n} has the default schema ${r.rows[0]?.s ?? '(none)'}, not ${schema}: ALTER USER [${n}] WITH DEFAULT_SCHEMA = [${schema}]`,
      );
  }
}

export type SnapshotState = 'already' | 'enabled' | 'no-permission' | 'busy' | 'failed';

/** What tedious says when the server closed the connection under it. */
const LOST_CONNECTION = new Set(['ECONNRESET', 'ESOCKET', 'ECONNCLOSED', 'EINVALIDSTATE']);

/** The application lock the migrations take: one process migrates at a time. */
const MIGRATIONS_LOCK = 'wansurvey.migrations';

/**
 * Turns READ_COMMITTED_SNAPSHOT on in the current database when it is off, so that reads see the
 * last committed version of a row instead of waiting for a writer's locks (the nightly retention,
 * a long import). Azure SQL Database has it on already; SQL Server and Managed Instance start with
 * it off. `ALTER DATABASE … SET` cannot run inside a transaction, so this runs after the
 * migrations, on its own, once: afterwards it is on and nothing is done. `WITH ROLLBACK IMMEDIATE`
 * rolls back whatever other sessions have open in the database at that moment (idle connections
 * are not touched); it holds the migrations' lock meanwhile and stands aside while another process
 * migrates ('busy': tried again at the next start). Without the permission (ALTER on the database:
 * the owner has it), or if it fails, it only warns: the application works either way, with readers
 * waiting for writers as before (`infra/sql/07-read-committed-snapshot.sql` for the DBA).
 */
export async function ensureReadCommittedSnapshot(
  db: Kysely<Record<string, never>>,
): Promise<SnapshotState> {
  const context = { context: 'Migrations' };
  try {
    const r = await sql<{ on: boolean; can: number | null }>`
      SELECT d.is_read_committed_snapshot_on AS [on],
        HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'ALTER') AS can
      FROM sys.databases d WHERE d.database_id = DB_ID()`.execute(db);
    const row = r.rows[0];
    if (row?.on) return 'already';
    if (!row || row.can !== 1) {
      log().warn(
        context,
        'READ_COMMITTED_SNAPSHOT is off and this login may not turn it on (ALTER on the database): readers wait for writers. Ask the DBA to run infra/sql/07-read-committed-snapshot.sql',
      );
      return 'no-permission';
    }
    // One connection for the lock (owned by the session), the ALTER and the release.
    const done = await db.connection().execute(async (c) => {
      const lock = await sql<{ r: number }>`DECLARE @r int;
        EXEC @r = sp_getapplock @Resource = ${MIGRATIONS_LOCK}, @LockMode = N'Exclusive',
          @LockOwner = N'Session', @LockTimeout = 0;
        SELECT @r AS r;`.execute(c);
      if ((lock.rows[0]?.r ?? -1) < 0) return false;
      try {
        await sql`ALTER DATABASE CURRENT SET READ_COMMITTED_SNAPSHOT ON WITH ROLLBACK IMMEDIATE`.execute(
          c,
        );
      } finally {
        await sql`EXEC sp_releaseapplock @Resource = ${MIGRATIONS_LOCK}, @LockOwner = N'Session'`
          .execute(c)
          .catch(() => undefined);
      }
      return true;
    });
    if (!done) {
      log().warn(
        context,
        'READ_COMMITTED_SNAPSHOT is off and another process is migrating: it is turned on at the next start',
      );
      return 'busy';
    }
    log().info(context, 'READ_COMMITTED_SNAPSHOT turned on');
    return 'enabled';
  } catch (e) {
    log().warn(
      context,
      `READ_COMMITTED_SNAPSHOT could not be turned on (${(e as Error).message}): readers wait for writers. See infra/sql/07-read-committed-snapshot.sql`,
    );
    return 'failed';
  }
}

/**
 * Ensures the restricted application user exists (password taken from the app's URL), then
 * applies the T-SQL migrations as the owner. On SQL Server and Managed Instance the user is made
 * from a server login of the same name (which needs ALTER ANY LOGIN), on Azure SQL Database it is a
 * contained user, and a contained user made by an older installation stays one (see `USER_SQL`);
 * nothing turns containment on. It owns nothing and is always under the security policy.
 */
export async function runMssqlMigrations(
  adminUrl: string,
  appUrl: string,
  options: MigrationOptions = {},
): Promise<void> {
  const schema = sqlName(
    'The schema',
    options.schema ?? process.env.DATABASE_SCHEMA ?? DEFAULT_SCHEMA,
  );
  const app = credentialsOf(appUrl);
  const appUser = sqlName('The application user', app.userName);
  const manageUsers = options.manageUsers ?? process.env.DATABASE_MANAGE_USERS !== 'false';
  const password = app.password;
  // A user of Microsoft Entra is made FROM EXTERNAL PROVIDER (or WITH SID), by someone signed in
  // with Entra: the DBA, not these migrations (infra/sql/08-entra-app-user.sql).
  if (manageUsers && app.entra)
    throw new Error(
      'DATABASE_URL signs in with Microsoft Entra: the DBA makes its user (infra/sql/08-entra-app-user.sql) and the migrations run with DATABASE_MANAGE_USERS=false',
    );
  if (manageUsers && !password)
    throw new Error('DATABASE_URL needs the application user’s password');
  const readonlyUrl = options.readonlyUrl ?? (process.env.DATABASE_READONLY_URL || undefined);
  const reader = readonlyUrl ? credentialsOf(readonlyUrl) : null;
  if (reader) {
    sqlName('The read-only user', reader.userName);
    if (manageUsers && !reader.password)
      throw new Error('DATABASE_READONLY_URL needs the user’s password');
    if (reader.userName.toLowerCase() === appUser.toLowerCase())
      throw new Error('The read-only user must not be the application user');
  }
  const names = { schema, appUser };
  const files = migrationFiles();
  const tables = tablesOf(files);

  const db = createMssqlDb<Record<string, never>>(adminUrl, {
    max: 1,
    requestTimeoutMs: 0,
    appName: 'wansurvey-migrate',
  });
  try {
    // One at a time: a second process starting together waits, and finds nothing left to do.
    // The lock belongs to this transaction.
    const migrate = () =>
      db.transaction().execute(async (tx) => {
        await sql`DECLARE @r int;
          EXEC @r = sp_getapplock @Resource = N'wansurvey.migrations', @LockMode = N'Exclusive',
            @LockOwner = N'Transaction', @LockTimeout = 600000;
          IF @r < 0 THROW 50002, 'Could not take the migrations lock', 1;`.execute(tx);
        // The schema first (owned by dbo, the database owner), then the users: the application user
        // finds the tables by its default schema, so the application names no schema at all.
        if (schema !== DEFAULT_SCHEMA)
          await sql
            .raw(
              `IF SCHEMA_ID('${schema}') IS NULL EXEC('CREATE SCHEMA [${schema}] AUTHORIZATION dbo');`,
            )
            .execute(tx);
        // Both users first, so that a missing server permission stops before any migration runs.
        if (manageUsers) {
          await sql.raw(userStatement(appUser, schema, nLiteral(password))).execute(tx);
          if (reader)
            await sql
              .raw(userStatement(reader.userName, schema, nLiteral(reader.password)))
              .execute(tx);
        } else await requireUsers(tx, schema, [appUser, ...(reader ? [reader.userName] : [])]);
        await sql
          .raw(
            `IF OBJECT_ID('${schema}.__migrations') IS NULL
          CREATE TABLE ${schema}.__migrations (name nvarchar(200) NOT NULL PRIMARY KEY,
            applied_at datetimeoffset(3) NOT NULL DEFAULT SYSDATETIMEOFFSET())`,
          )
          .execute(tx);
        const done = await sql<{
          name: string;
        }>`SELECT name FROM ${sql.raw(schema + '.__migrations')}`.execute(tx);
        const applied = new Set(done.rows.map((r) => r.name));
        // A new database takes the baseline instead of replaying the migrations it covers.
        const base = applied.size === 0 && options.baseline !== false ? loadBaseline() : null;
        if (base) {
          for (const batch of base.batches) {
            const text = withNames(batch, names);
            const run = schema === DEFAULT_SCHEMA ? text : qualifyTables(text, tables, schema);
            try {
              await sql.raw(run).execute(tx);
            } catch (e) {
              log().error(
                { context: 'Migrations' },
                `The baseline failed on: ${run.slice(0, 300)}`,
              );
              throw e;
            }
          }
          log().info(
            { context: 'Migrations' },
            `Baseline applied (${base.covers.length} migrations)`,
          );
          for (const name of base.covers) {
            await sql`INSERT INTO ${sql.raw(schema + '.__migrations')} (name) VALUES (${name})`.execute(
              tx,
            );
            applied.add(name);
          }
        }
        for (const file of files) {
          if (applied.has(file.name)) continue;
          for (const batch of file.batches) {
            const text = withNames(batch, names);
            if (!text) continue;
            const run = schema === DEFAULT_SCHEMA ? text : qualifyTables(text, tables, schema);
            try {
              await sql.raw(run).execute(tx);
            } catch (e) {
              // A failed statement dooms the transaction and its rollback hides the cause: say it here.
              log().error(
                { context: 'Migrations' },
                `Migration ${file.name} failed on: ${run.slice(0, 300)}`,
              );
              throw e;
            }
          }
          await sql`INSERT INTO ${sql.raw(schema + '.__migrations')} (name) VALUES (${file.name})`.execute(
            tx,
          );
          log().info({ context: 'Migrations' }, `Applied ${file.name}`);
        }
        // The read-only user of the analysis model: it reads the model's views without personal data
        // (`bi_lector_*`) and nothing else, neither the model's tables nor the application's.
        if (reader) await sql.raw(readerStatements(schema, reader.userName)).execute(tx);
      });
    try {
      await migrate();
    } catch (e) {
      // Another process turning READ_COMMITTED_SNAPSHOT on (`WITH ROLLBACK IMMEDIATE`) closes the
      // connection of a migration waiting for its lock, once, on the first start of a version that
      // does it: tried again on a new connection. Any other failure stands.
      if (sqlNumber(e) !== undefined || !LOST_CONNECTION.has((e as { code?: string }).code ?? ''))
        throw e;
      log().warn({ context: 'Migrations' }, `Migrations tried again: ${(e as Error).message}`);
      await new Promise((r) => setTimeout(r, 2000));
      await migrate();
    }
    // After the transaction: ALTER DATABASE … SET cannot run inside one.
    await ensureReadCommittedSnapshot(db);
  } finally {
    await db.destroy();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const admin = process.env.DATABASE_ADMIN_URL;
  const app = process.env.DATABASE_URL;
  if (!admin || !app) {
    console.error('DATABASE_ADMIN_URL and DATABASE_URL are required');
    process.exit(1);
  }
  runMssqlMigrations(admin, app)
    .then(() => console.log('SQL Server migrations applied'))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
