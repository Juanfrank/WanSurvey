import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { must } from '@wansurvey/schema';
import {
  APP_USER,
  DEFAULT_SCHEMA,
  loadBaseline,
  migrationFiles,
  readerStatements,
  qualifyTables,
  sqlName,
  tablesOf,
  userStatement,
  withNames,
} from './migrate.js';

export interface ScriptOptions {
  /** The schema of the application's tables (default `dbo`). */
  schema?: string;
  /** The read/write user the application connects as (default `wansurvey_app`). */
  appUser?: string;
  /** The read-only user of the analysis model (the `bi_` tables and views); none by default. */
  readonlyUser?: string;
  /**
   * The SQL users are made by the DBA: the script checks that they exist, with the schema as
   * default, instead of making them (and needs no passwords).
   */
  usersByDba?: boolean;
  /** Only the migrations from this one on (an upgrade): `0012` or `0012_name.sql`. No baseline then. */
  from?: string;
  /**
   * `tables`: the schema and the structure (the baseline: plain CREATE statements, no migrations),
   * with no user and no permission (1). `users`: the users (or a check of them) and the permissions
   * of that structure (2), after (1). `migrations`: the migrations the baseline does not cover, with
   * their own permissions, only when there are some (3), after (2). `all` (default): everything, in
   * one file.
   */
  part?: 'all' | 'tables' | 'users' | 'migrations';
  /** A baseline file other than the repository's (tests). */
  baselineFile?: string;
  /**
   * A clean slate (`all` and `tables` only): before making the structure, drop every table, view,
   * procedure, function and security policy that the migrations make in the schema (and the
   * record of migrations), in the same transaction. ALL THEIR DATA IS LOST. The users and logins
   * are kept. The file asks for the name of the database in a `DECLARE` line at its top.
   */
  reset?: boolean;
}

/**
 * What the migrations make, as [schema, name]: every table, view, procedure, function, trigger and
 * security policy any migration or the baseline creates, in the schema chosen; and, for an older
 * installation that had them, the objects of the old `bi` and `rls` schemas. An object a later
 * migration dropped or renamed is in it too, so a database left half way is emptied as well.
 */
export function resetTargets(schema: string, baselineFile?: string): [string, string][] {
  const out = new Map<string, [string, string]>();
  const add = (s: string, n: string) => out.set(`${s}.${n}`.toLowerCase(), [s, n]);
  const create = new RegExp(
    `CREATE\\s+(?:OR\\s+ALTER\\s+)?(?:TABLE|VIEW|FUNCTION|PROC(?:EDURE)?|TRIGGER|SECURITY\\s+POLICY)\\s+(?:\\[?([A-Za-z_][A-Za-z0-9_]*)\\]?\\.)?\\[?([A-Za-z_][A-Za-z0-9_]*)\\]?`,
    'gi',
  );
  const batches = [
    ...migrationFiles().flatMap((f) => f.batches),
    ...(loadBaseline(baselineFile)?.batches ?? []),
  ];
  for (const raw of batches) {
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
    for (const [, s, n] of code.matchAll(create)) {
      const name = must(n, 'an object name');
      const owner = s?.toLowerCase();
      if (owner === 'bi' || owner === 'rls') {
        add(owner, name); // the old schema of an older installation
        add(schema, `${owner}_${name}`);
      } else add(schema, name);
    }
  }
  add(schema, '__migrations');
  return [...out.values()].sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));
}

/**
 * The T-SQL that empties the schema of what the migrations make, inside the file's transaction:
 * the security policies, the foreign keys of those tables, then the procedures, views, functions
 * and tables, each once nothing left still depends on it. The old `bi` and `rls` schemas go if
 * they end up empty.
 */
function resetStatements(schema: string, baselineFile?: string): string {
  const rows = resetTargets(schema, baselineFile).map(([s, n]) => `(N'${s}', N'${n}')`);
  const values: string[] = [];
  for (let i = 0; i < rows.length; i += 500) values.push(rows.slice(i, i + 500).join(',\n  '));
  return `-- ─── Clean slate: drop what the migrations make in ${schema} (the data goes with it) ───
IF @ConfirmDatabase <> DB_NAME()
  THROW 50001, 'Write the name of this database in the DECLARE @ConfirmDatabase line at the top: everything WanSurvey made in it is dropped.', 1;
DECLARE @wanted TABLE (s sysname NOT NULL, n sysname NOT NULL, PRIMARY KEY (s, n));
${values.map((v) => `INSERT INTO @wanted (s, n) VALUES\n  ${v};`).join('\n')}
-- Only a schema WanSurvey made (it has its record of migrations): the same names in a schema of
-- another application are never dropped.
IF OBJECT_ID(N'${schema}.__migrations', N'U') IS NULL AND EXISTS (
  SELECT 1 FROM sys.objects o JOIN @wanted w ON w.s = SCHEMA_NAME(o.schema_id) AND w.n = o.name
  WHERE w.s = N'${schema}')
  THROW 50001, 'The schema ${schema} has no record of WanSurvey migrations (${schema}.__migrations): its tables may belong to another application. Nothing was dropped.', 1;
DECLARE @drop nvarchar(max) = N'';
SELECT @drop += N'DROP SECURITY POLICY ' + QUOTENAME(SCHEMA_NAME(p.schema_id)) + N'.' + QUOTENAME(p.name) + N';'
FROM sys.security_policies p JOIN @wanted w ON w.s = SCHEMA_NAME(p.schema_id) AND w.n = p.name;
EXEC (@drop);
SET @drop = N'';
SELECT @drop += N'ALTER TABLE ' + QUOTENAME(OBJECT_SCHEMA_NAME(f.parent_object_id)) + N'.'
  + QUOTENAME(OBJECT_NAME(f.parent_object_id)) + N' DROP CONSTRAINT ' + QUOTENAME(f.name) + N';'
FROM sys.foreign_keys f
JOIN @wanted w ON w.s = OBJECT_SCHEMA_NAME(f.parent_object_id) AND w.n = OBJECT_NAME(f.parent_object_id);
EXEC (@drop);
-- Each round drops what nothing left still uses (a view before its table, a function after the
-- views and constraints that call it); triggers and indexes go with their tables.
DECLARE @left TABLE (id int PRIMARY KEY, stmt nvarchar(600) NOT NULL);
WHILE 1 = 1
BEGIN
  DELETE FROM @left;
  INSERT INTO @left (id, stmt)
  SELECT o.object_id,
    CASE o.type WHEN 'U' THEN N'DROP TABLE ' WHEN 'V' THEN N'DROP VIEW ' WHEN 'P' THEN N'DROP PROCEDURE '
      ELSE N'DROP FUNCTION ' END + QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name) + N';'
  FROM sys.objects o JOIN @wanted w ON w.s = SCHEMA_NAME(o.schema_id) AND w.n = o.name
  WHERE o.type IN ('U', 'V', 'P', 'FN', 'IF', 'TF');
  IF NOT EXISTS (SELECT 1 FROM @left) BREAK;
  SET @drop = N'';
  SELECT @drop += l.stmt FROM @left l
  WHERE NOT EXISTS (
    SELECT 1 FROM sys.sql_expression_dependencies d
    JOIN sys.objects r ON r.object_id = d.referencing_id
    JOIN @left u ON u.id = CASE WHEN r.parent_object_id <> 0 THEN r.parent_object_id ELSE r.object_id END
    WHERE d.referenced_id = l.id AND u.id <> l.id
      AND (d.is_schema_bound_reference = 1 OR r.type NOT IN ('P', 'V', 'FN', 'IF', 'TF')));
  IF @drop = N''
    THROW 50003, 'The clean slate cannot go on: some objects of WanSurvey depend on each other or on objects of another application. Nothing was changed.', 1;
  EXEC (@drop);
END;
${['bi', 'rls']
  .filter((x) => x !== schema.toLowerCase())
  .map(
    (
      x,
    ) => `IF SCHEMA_ID(N'${x}') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys.objects WHERE schema_id = SCHEMA_ID(N'${x}'))
  AND NOT EXISTS (SELECT 1 FROM sys.types WHERE schema_id = SCHEMA_ID(N'${x}'))
  EXEC (N'DROP SCHEMA [${x}]');`,
  )
  .join('\n')}
PRINT N'Clean slate: what WanSurvey had made in ${schema} is dropped.';`;
}

/** A batch made only of GRANT, DENY and REVOKE: the permissions, which need the users. */
export function isPermissionBatch(batch: string): boolean {
  const code = batch.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
  const statements = code
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean);
  return statements.length > 0 && statements.every((x) => /^(GRANT|DENY|REVOKE)\b/i.test(x));
}

const lit = (v: string) => v.replace(/'/g, "''");

/**
 * What a statement of the baseline is, for the comments that divide the file: its kind (a heading
 * for each kind) and its name (a comment for each object). The statements are already named for the
 * schema chosen, so the names read as they will be in the database.
 */
export function describeStatement(text: string): { group: string; label: string } | null {
  const name = '(?:\\[?\\w+\\]?\\.)?\\[?(\\w+)\\]?';
  const m = (re: string) => new RegExp(`^\\s*${re}`, 'i').exec(text);
  let r: RegExpExecArray | null;
  if ((r = m(`CREATE\\s+TABLE\\s+${name}`))) return { group: 'Tables', label: `Table ${r[1]}` };
  if ((r = m(`ALTER\\s+TABLE\\s+${name}\\s+ADD\\s+CONSTRAINT\\s+\\[?(\\w+)\\]?\\s+FOREIGN`)))
    return { group: 'Foreign keys', label: `${r[1]}: ${r[2]}` };
  if (
    (r = m(
      `CREATE\\s+(?:UNIQUE\\s+)?(?:(?:NON)?CLUSTERED\\s+)?INDEX\\s+\\[?(\\w+)\\]?\\s+ON\\s+${name}`,
    ))
  )
    return { group: 'Indexes', label: `${r[1]} on ${r[2]}` };
  if ((r = m(`CREATE\\s+FUNCTION\\s+${name}`)))
    return { group: 'Functions and views', label: `Function ${r[1]}` };
  if ((r = m(`CREATE\\s+VIEW\\s+${name}`)))
    return { group: 'Functions and views', label: `View ${r[1]}` };
  if ((r = m(`CREATE\\s+PROC(?:EDURE)?\\s+${name}`)))
    return { group: 'Procedures', label: `Procedure ${r[1]}` };
  if ((r = m(`CREATE\\s+TRIGGER\\s+${name}`)))
    return { group: 'Triggers', label: `Trigger ${r[1]}` };
  if ((r = m(`CREATE\\s+SECURITY\\s+POLICY\\s+${name}`)))
    return { group: 'Row-level security', label: `Policy ${r[1]}` };
  if (m('EXEC\\s+(?:\\w+\\.)?bi_refrescar_dimensiones'))
    return { group: 'Initial data', label: 'The dimensions of the analysis model, filled once' };
  if ((r = m(`(?:GRANT|DENY|REVOKE)\\s+[A-Z, ]+\\s+ON\\s+${name}`)))
    return { group: 'Permissions of the application user', label: `On ${r[1]}` };
  return null;
}

/** The migrations that the baseline does not cover (none when there is no baseline, or with `from`). */
export function pendingMigrations(
  options: { from?: string; baselineFile?: string } = {},
): string[] {
  const base = options.from ? null : loadBaseline(options.baselineFile);
  if (!base) return [];
  const covered = new Set(base.covers);
  return migrationFiles()
    .map((f) => f.name)
    .filter((n) => !covered.has(n));
}

/**
 * One plain T-SQL batch (any client: no `GO`, no `sqlcmd`), that does what `runMssqlMigrations` does with the names chosen. A new
 * installation takes the **baseline** (the structure the migrations leave, as plain CREATE statements)
 * and not the history of migrations: (1) the schema and the structure, (2) the users and the
 * permissions, and (3) only if some migration is newer than the baseline, those migrations. Passwords
 * are `DECLARE` lines at the top (placeholders), never written in it. Each file is one transaction, so a
 * failure leaves nothing half done; (1) and (3) refuse to run twice over what they made, (2) can be
 * run again (to change a password).
 */
export function buildScript(options: ScriptOptions = {}): string {
  const schema = sqlName('The schema', options.schema ?? DEFAULT_SCHEMA);
  const appUser = sqlName('The application user', options.appUser ?? APP_USER);
  const reader = options.readonlyUser ? sqlName('The read-only user', options.readonlyUser) : null;
  if (reader && reader.toLowerCase() === appUser.toLowerCase())
    throw new Error('The read-only user must not be the application user');
  const byDba = !!options.usersByDba;
  const part = options.part ?? 'all';
  const reset = !!options.reset;
  if (reset && (part === 'users' || part === 'migrations'))
    throw new Error('--reset goes with the structure: --part all or --part tables');
  if (reset && options.from)
    throw new Error('--reset makes everything again: it does not go with --from');
  const all = migrationFiles();
  const base = options.from ? null : loadBaseline(options.baselineFile);
  let files = all;
  if (options.from) {
    const at = all.findIndex(
      (f) => f.name === options.from || f.name.startsWith(`${options.from}_`),
    );
    if (at < 0) throw new Error(`No migration "${options.from}"`);
    files = all.slice(at);
  }
  if (!files.length) throw new Error('No migrations to write');
  const covers = base?.covers ?? [];
  // Without a baseline (or from a given migration) the migrations are the structure.
  const pendingFiles = base ? files.filter((f) => !covers.includes(f.name)) : [];
  const withStructure = part === 'all' || part === 'tables';
  const withUsers = part === 'all' || part === 'users';
  const withMigrations = part === 'all' || part === 'migrations';
  const passwords = !byDba && withUsers;
  const tables = tablesOf(all);
  const names = { schema, appUser };
  const users = [appUser, ...(reader ? [reader] : [])];
  const migrations = `${schema}.__migrations`;
  const firstFile = must(files[0], 'a migration to write');
  const lastFile = must(files.at(-1), 'a migration to write');
  const first = base ? must(covers[0], 'a migration the baseline covers') : firstFile.name;
  const lastStructure = base
    ? must(covers.at(-1), 'a migration the baseline covers')
    : lastFile.name;
  const last = (pendingFiles.at(-1) ?? { name: lastStructure }).name;
  // From the first migration there is none before it to check for.
  const previous = !base && files !== all ? (all[all.indexOf(firstFile) - 1] ?? null) : null;
  const out: string[] = [];
  // One T-SQL batch for the whole file: a statement of the file runs through EXEC (as a string), so
  // that it is compiled when it is reached (after what comes before it exists), as a GO would do.
  const batch = (text: string) => out.push(`EXEC(N'${text.trim().replace(/'/g, "''")}');`, '');
  const raw = (text: string) => out.push(text.trim(), '');
  const named = (b: string) => {
    const text = withNames(b, names);
    return schema === DEFAULT_SCHEMA ? text : qualifyTables(text, tables, schema);
  };
  const title = {
    all: 'the schema, structure, security policy and permissions, in one file',
    tables: '(1 of 2, and 3 if migrations are pending) the schema and the structure',
    users: '(2) the SQL users and the permissions, after (1)',
    migrations:
      '(3) the migrations newer than the structure of (1): only if there are any, after (2)',
  }[part];
  const resetNote = reset
    ? `

  CLEAN SLATE: before making the structure it DROPS every table, view, procedure, function and
  security policy that WanSurvey makes in the schema ${schema}, WITH ALL THEIR DATA (the people,
  the cases, the interviews, the audit log). Nothing else in the database is touched, nor the users
  and logins. Make a backup first. Write the name of the database in the DECLARE @ConfirmDatabase
  line at the top: the file refuses to run in any other database.`
    : '';
  const run = `Connect to the database as its owner with any T-SQL client (SSMS, Azure Data Studio,
  the query editor of the Azure portal) and run the whole file${
    passwords
      ? `.
  Before that, write the password${reader ? 's' : ''} in the DECLARE line${reader ? 's' : ''} at the top (${appUser}${reader ? `, ${reader}` : ''})`
      : ''
  }`;
  const rule = {
    all: `All of it is one transaction: if a statement fails it stops and nothing is kept. It refuses to
  run again over what it already made (the migrations are recorded in ${migrations}).`,
    tables: `One transaction: if a statement fails it stops and nothing is kept. It refuses to run
  again over what it already made (recorded in ${migrations}). Then run (2).`,
    users: `One transaction. It needs (1) done, and can be run again (to change a password, or after an
  upgrade): it creates what is missing and grants again what is granted.`,
    migrations: `One transaction, with its own permissions. It needs (1) and (2) done and refuses to run twice.
  Only needed when the migrations of this repository are newer than the structure of (1).`,
  }[part];
  const resetRule = reset
    ? `
  With the clean slate it can be run again: each run drops what the last one made.`
    : '';

  out.push(
    `/*
  WanSurvey: ${title}.
  Generated by \`pnpm --filter @wansurvey/api db:script\`${
    base
      ? `; the structure is the baseline of ${covers.length} migrations
  (${first} to ${lastStructure}), written as plain CREATE statements${
    pendingFiles.length
      ? `; ${pendingFiles.length} newer migration${pendingFiles.length === 1 ? '' : 's'} follow (${must(pendingFiles[0], 'a newer migration').name}${pendingFiles.length > 1 ? ` to ${last}` : ''})`
      : '; no migration is newer'
  }`
      : ` from ${files.length} migrations
  (${firstFile.name} to ${lastFile.name})`
  }.
  Do not edit it: generate it again.${resetNote}

  Schema ............ ${schema}
  Read/write user ... ${appUser}${reader ? `\n  Read-only user .... ${reader}` : ''}
  Users ............. ${byDba ? 'made by the DBA before this (checked here)' : 'made here, with the passwords you pass'}${
    withUsers && !byDba
      ? `

  On SQL Server and Azure SQL Managed Instance each user is made from a server LOGIN of the same name
  (CREATE LOGIN, or ALTER LOGIN to set its password, then CREATE USER ... FOR LOGIN): the login that
  runs this needs the server permission ALTER ANY LOGIN (or securityadmin). Without it, let the DBA
  make the logins and users and generate this file with --users-by-dba. On Azure SQL Database they
  are contained users with a password. Nothing here changes a server setting or the containment of
  the database; a contained user made by an older installation is kept as it is.`
      : ''
  }

  Run it ${reset ? '' : 'ONCE '}as the OWNER of the database (it is \`dbo\` in it), in the database:

  ${run}

  ${rule}${resetRule}
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;
-- The options of an application connection (some clients have them off): indexed views, filtered indexes
-- and computed columns need them, and procedures and views keep the ones they are made with.
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET NUMERIC_ROUNDABORT OFF;
SET QUOTED_IDENTIFIER ON;${
      reset
        ? `

-- Clean slate: the name of the database to empty, written by hand, as a check.
DECLARE @ConfirmDatabase sysname = N'<<name of the database to empty>>';`
        : ''
    }${
      passwords
        ? `

-- The passwords: write them here, once. They are used only to make the users, never stored.
DECLARE @AppPassword nvarchar(4000) = N'<<password of ${appUser}>>';${
            reader ? `\nDECLARE @ReaderPassword nvarchar(4000) = N'<<password of ${reader}>>';` : ''
          }`
        : ''
    }

BEGIN TRY`,
    '',
  );
  raw(`IF USER_NAME() <> N'dbo' THROW 50001, 'Run it as the owner of the database (dbo).', 1;`);
  if (passwords) {
    raw(
      `IF @AppPassword LIKE N'<<%'${reader ? " OR @ReaderPassword LIKE N'<<%'" : ''}
  THROW 50001, 'Write the passwords in the DECLARE lines at the top of the file.', 1;`,
    );
  }
  raw('BEGIN TRANSACTION;');
  if (reset) raw(resetStatements(schema, options.baselineFile));
  if (withStructure && schema !== DEFAULT_SCHEMA)
    batch(`IF SCHEMA_ID('${schema}') IS NULL EXEC('CREATE SCHEMA [${schema}] AUTHORIZATION dbo');`);
  // What must be there before this file, and what must not be.
  if (part === 'users' || part === 'migrations') {
    const todo = `The structure is not made yet (or not up to ${lastStructure}): run (1) first.`;
    // Two batches: the second names a table that the first has found to exist.
    batch(`IF OBJECT_ID('${migrations}') IS NULL THROW 50002, '${todo}', 1;`);
    batch(
      `IF NOT EXISTS (SELECT 1 FROM ${migrations} WHERE name = N'${lit(lastStructure)}') THROW 50002, '${todo}', 1;`,
    );
  }
  if (withUsers && byDba) {
    for (const u of users)
      batch(
        `IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'${u}' AND type IN ('S', 'U', 'E', 'X'))
  THROW 50001, 'The SQL user ${u} does not exist: the DBA makes it (infra/sql/03-users.sql).', 1;
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'${u}' AND default_schema_name = N'${schema}')
  THROW 50001, 'The SQL user ${u} must have the default schema ${schema}: ALTER USER [${u}] WITH DEFAULT_SCHEMA = [${schema}].', 1;`,
      );
  } else if (withUsers) {
    // The schema may be named before it exists (the default schema of a user is only a name).
    // SQL Server and Managed Instance: a server login and the user for it (the owner needs ALTER ANY
    // LOGIN); Azure SQL Database: a contained user; a contained user already there stays one.
    out.push(
      `-- ─── The users: on SQL Server and Managed Instance a server login of the same name and the user for it
-- (the login running this needs the server permission ALTER ANY LOGIN); on Azure SQL Database a
-- contained user with a password. A contained user made by an older installation stays as it is. ───`,
      '',
    );
    raw(userStatement(appUser, schema, '@AppPassword'));
    if (reader) raw(userStatement(reader, schema, '@ReaderPassword'));
  }
  // A heading when the kind of object changes, and a comment for each object, before its statement.
  const section = (text: string, current: string): string => {
    const d = describeStatement(text);
    if (!d) return current;
    if (d.group !== current)
      out.push(
        `-- ${'═'.repeat(3)} ${d.group} ${'═'.repeat(Math.max(3, 66 - d.group.length))}`,
        '',
      );
    out.push(`-- ─── ${d.label} ${'─'.repeat(Math.max(3, 62 - d.label.length))}`);
    return d.group;
  };
  const recorded = (names: string[]) =>
    `INSERT INTO ${migrations} (name) VALUES ${names.map((n) => `(N'${lit(n)}')`).join(', ')};`;
  if (withStructure) {
    batch(
      `IF OBJECT_ID('${migrations}') IS NULL
  CREATE TABLE ${migrations} (name nvarchar(200) NOT NULL PRIMARY KEY,
    applied_at datetimeoffset(3) NOT NULL DEFAULT SYSDATETIMEOFFSET());`,
    );
  }
  const guard = (wanted: string[], extra = '') => {
    batch(
      `IF EXISTS (SELECT 1 FROM ${migrations} WHERE name IN (${wanted.map((n) => `N'${lit(n)}'`).join(', ')}))
  THROW 50002, 'This part is already applied: this script is for a first run${
    options.from ? ' (generate one with --from for an upgrade)' : ''
  }.', 1;${extra}`,
    );
  };
  if (base) {
    if (withStructure) {
      guard(covers);
      out.push('-- ─── The structure (the baseline) ───', '');
      let group = '';
      for (const b of base.batches) {
        if (isPermissionBatch(b)) continue;
        const text = named(b);
        if (!text) continue;
        group = section(text, group);
        batch(text);
      }
      batch(recorded(covers));
    }
    if (withMigrations && pendingFiles.length) {
      if (part === 'migrations') guard(pendingFiles.map((f) => f.name));
      for (const file of pendingFiles) {
        out.push(`-- ─── ${file.name} ${'─'.repeat(Math.max(3, 70 - file.name.length))}`, '');
        for (const b of file.batches) {
          const text = named(b);
          if (text) batch(text);
        }
        batch(recorded([file.name]));
      }
    } else if (part === 'migrations') {
      out.push(
        '-- No migration is newer than the structure of (1): there is nothing to apply.',
        '',
      );
      raw(`PRINT N'No migrations pending: nothing to do.';`);
    }
    if (withUsers) {
      let group = '';
      for (const b of base.batches)
        if (isPermissionBatch(b)) {
          const text = named(b);
          group = section(text, group);
          batch(text);
        }
    }
  } else {
    if (withStructure) {
      const wanted = files.map((f) => f.name);
      guard(
        wanted,
        previous
          ? `\nIF NOT EXISTS (SELECT 1 FROM ${migrations} WHERE name = N'${lit(previous.name)}')
  THROW 50002, 'The database is not at ${previous.name}: this script continues from there.', 1;`
          : '',
      );
    }
    for (const file of files) {
      const body = file.batches.filter((b) =>
        part === 'all' || part === 'migrations' ? true : isPermissionBatch(b) === !withStructure,
      );
      if (!body.length) continue;
      out.push(`-- ─── ${file.name} ${'─'.repeat(Math.max(3, 70 - file.name.length))}`, '');
      for (const b of body) {
        const text = named(b);
        if (text) batch(text);
      }
      if (withStructure || part === 'migrations') batch(recorded([file.name]));
    }
  }
  if (reader && withUsers) {
    out.push(
      '-- ─── The read-only user: the views of the analysis model without personal data (bi_lector_) ───',
      '',
    );
    batch(readerStatements(schema, reader));
  }
  raw('COMMIT TRANSACTION;');
  out.push(
    `PRINT N'Done: ${
      part === 'users'
        ? `users and permissions of schema ${schema}`
        : part === 'migrations'
          ? base && !pendingFiles.length
            ? `no migrations pending in schema ${schema}`
            : `${pendingFiles.length || files.length} migration${(pendingFiles.length || files.length) === 1 ? '' : 's'} applied in schema ${schema}`
          : `the structure of schema ${schema}${base ? ` (${covers.length} migrations in a baseline)` : ` (${files.length} migrations)`}`
    }.';`,
    '',
    `END TRY
BEGIN CATCH
  IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
  THROW;
END CATCH`,
    '',
  );
  return out.join('\n');
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--help')) {
    console.log(`Usage: db:script [--schema survey] [--app-user survey_rw] [--readonly-user survey_ro]
                 [--users-by-dba] [--from 0012] [--part tables|users|migrations] [--reset] [--out wansurvey.sql]
--reset: a clean slate, with --part all or tables: drops what WanSurvey made in the schema, with
         all its data, then makes it again (one transaction).
Names default to DATABASE_SCHEMA, the user of DATABASE_URL and of DATABASE_READONLY_URL.`);
    process.exit(0);
  }
  const userOf = (url: string | undefined) =>
    url ? decodeURIComponent(new URL(url.replace(/^mssql:/, 'http:')).username) : undefined;
  try {
    const text = buildScript({
      schema: arg('schema') ?? process.env.DATABASE_SCHEMA,
      appUser: arg('app-user') ?? userOf(process.env.DATABASE_URL),
      readonlyUser: arg('readonly-user') ?? userOf(process.env.DATABASE_READONLY_URL),
      usersByDba:
        process.argv.includes('--users-by-dba') || process.env.DATABASE_MANAGE_USERS === 'false',
      from: arg('from'),
      reset: process.argv.includes('--reset'),
      ...(arg('part') ? { part: arg('part') as 'all' | 'tables' | 'users' | 'migrations' } : {}),
    });
    const out = arg('out');
    if (out) {
      writeFileSync(out, text);
      console.error(`Written to ${out}`);
    } else process.stdout.write(text);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
