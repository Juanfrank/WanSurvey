import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Connection, Request } from 'tedious';
import { createMssqlDb, parseMssqlUrl } from '../../src/db/mssql/connection.js';
import { loadBaseline, migrationFiles } from '../../src/db/mssql/migrate.js';
import { buildScript, pendingMigrations, resetTargets } from '../../src/db/mssql/script.js';
import { ADMIN_URL, configured } from './harness.js';

describe('the one-file SQL script', () => {
  it('names the schema and the users, writes no password, and leaves nothing in dbo', () => {
    const text = buildScript({ schema: 'survey', appUser: 'survey_rw', readonlyUser: 'survey_ro' });
    expect(text).toContain('CREATE SCHEMA [survey]');
    expect(text).toContain('DECLARE @AppPassword nvarchar(4000)');
    expect(text).toContain('DECLARE @ReaderPassword nvarchar(4000)');
    expect(text).toContain("@u = N'survey_rw', @pw = @AppPassword, @schema = N'survey'");
    expect(text).toContain("@u = N'survey_ro', @pw = @ReaderPassword, @schema = N'survey'");
    // Plain T-SQL: no sqlcmd directives, no GO, no sqlcmd variables.
    expect(text).not.toMatch(/^(GO|:on error)/m);
    expect(text).not.toContain('$(');
    expect(text).not.toMatch(/\bdbo\.(?=[A-Za-z_[])/);
    expect(text).not.toContain('wansurvey_app');
    expect(text).toContain("N'' TO [survey_ro]");
    expect(text).not.toMatch(/\b(bi|rls)\./);
    expect(text).not.toContain('CREATE SCHEMA [bi]');
    // The baseline, not the history: one record of what it covers, and no ALTER of the migrations.
    expect(text.match(/INSERT INTO survey\.__migrations/g)).toHaveLength(1);
    expect(text).toContain('baseline');
    expect(text).not.toMatch(/^\s*sp_rename|EXEC sp_rename/m);
    expect(text.indexOf('BEGIN TRANSACTION')).toBeLessThan(text.indexOf('COMMIT TRANSACTION'));
  });

  it('makes logins and users for them, or contained users on Azure SQL Database, and never turns on containment', () => {
    const text = buildScript({ schema: 'survey', appUser: 'survey_rw', readonlyUser: 'survey_ro' });
    // Chosen in T-SQL, where it runs: the file does not know the server.
    expect(text).toContain("CAST(SERVERPROPERTY(''EngineEdition'') AS int) = 5");
    expect(text).toContain("N''CREATE LOGIN ''");
    expect(text).toContain("N''ALTER LOGIN ''");
    expect(text).toContain("N'' FOR LOGIN ''");
    expect(text).toContain("HAS_PERMS_BY_NAME(NULL, NULL, ''ALTER ANY LOGIN'')");
    expect(text).toContain('needs the server permission ALTER ANY LOGIN');
    for (const t of [buildScript(), text, buildScript({ part: 'users' })]) {
      expect(t).not.toMatch(/CONTAINMENT/);
      expect(t).not.toMatch(/contained database authentication/i);
      expect(t).not.toMatch(/sp_configure/i);
    }
    // The tables need no login.
    expect(buildScript({ part: 'tables' })).not.toContain('LOGIN');
  });

  it('checks the users instead of making them when the DBA makes them', () => {
    const text = buildScript({ schema: 'survey', appUser: 'survey_rw', usersByDba: true });
    expect(text).not.toContain('CREATE USER');
    expect(text).not.toContain('CREATE LOGIN');
    expect(text).not.toContain('@AppPassword');
    expect(text).toContain('must have the default schema survey');
  });

  it('writes only the later migrations for an upgrade, and says where it continues from', () => {
    const all = migrationFiles();
    const last = all.at(-1)!.name;
    const text = buildScript({ from: last.slice(0, 4) });
    expect(text.match(/INSERT INTO dbo\.__migrations/g)).toHaveLength(1);
    expect(text).toContain(`The database is not at ${all.at(-2)!.name}`);
    expect(() => buildScript({ from: '9999' })).toThrow(/No migration/);
  });

  it('splits into (1) the tables and (2) the users and every permission', () => {
    const opts = { schema: 'survey', appUser: 'survey_rw', readonlyUser: 'survey_ro' };
    const tables = buildScript({ ...opts, part: 'tables' });
    const users = buildScript({ ...opts, part: 'users' });
    expect(tables).toContain('CREATE TABLE survey.tenants');
    expect(tables).not.toContain('CREATE USER');
    expect(tables).not.toMatch(/^EXEC\(N'GRANT [A-Z, ]+ ON survey\.\w+ TO survey_rw/m);
    expect(users).not.toContain('CREATE TABLE survey.tenants');
    expect(users).toMatch(/^EXEC\(N'GRANT [A-Z, ]+ ON survey\.\w+ TO survey_rw/m);
    expect(users).toContain('run (1) first');
    expect(users).not.toContain('INSERT INTO survey.__migrations');
  });

  it('divides the structure in commented sections: a heading per kind, a comment per object', () => {
    const text = buildScript({ schema: 'survey', part: 'tables' });
    for (const heading of [
      'Tables',
      'Foreign keys',
      'Indexes',
      'Functions and views',
      'Procedures',
      'Triggers',
      'Row-level security',
    ])
      expect(text).toContain(`-- ═══ ${heading} `);
    // Every CREATE TABLE has its own comment right before it.
    // (the record of the migrations is made by the script itself, before the structure)
    const tables = [...text.matchAll(/CREATE TABLE survey\.(\w+) \(/g)]
      .map((m) => m[1]!)
      .filter((t) => t !== '__migrations');
    expect(tables.length).toBeGreaterThan(70);
    for (const t of tables)
      expect(text).toMatch(
        new RegExp(`-- ─── Table ${t} ─+\\nEXEC\\(N'CREATE TABLE survey\\.${t} \\(`),
      );
    // A heading is written once, not each time the kind comes up again.
    expect(text.match(/-- ═══ Tables /g)).toHaveLength(1);
    expect(text.match(/-- ═══ Functions and views /g)).toHaveLength(1);
    const users = buildScript({ schema: 'survey', appUser: 'survey_rw', part: 'users' });
    expect(users).toContain('-- ═══ Permissions of the application user ');
    expect(users).toMatch(/-- ─── On tenants ─+\nEXEC\(N'GRANT/);
  });

  it('leaves the migrations out of the installation, and writes them apart when some are newer', () => {
    // The baseline of this repository covers every migration: there is nothing pending.
    expect(pendingMigrations()).toEqual([]);
    const none = buildScript({ schema: 'survey', part: 'migrations' });
    expect(none).toContain('nothing to do');
    expect(none).not.toMatch(/ALTER TABLE|CREATE TABLE/);
    // A baseline that stops one migration short: that one is the third script, with its own permissions.
    const dir = mkdtempSync(join(tmpdir(), 'baseline-'));
    try {
      const real = loadBaseline()!;
      const short = join(dir, 'baseline.sql');
      const covers = real.covers.slice(0, -1);
      writeFileSync(
        short,
        `-- covers: ${covers.join(', ')}\n${real.batches.join('\n--> statement-breakpoint\n')}\n`,
      );
      const last = migrationFiles().at(-1)!.name;
      expect(pendingMigrations({ baselineFile: short })).toEqual([last]);
      const opts = { schema: 'survey', appUser: 'survey_rw', baselineFile: short };
      const third = buildScript({ ...opts, part: 'migrations' });
      expect(third).toContain(`-- ─── ${last}`);
      expect(third).toContain('run (1) first');
      expect(buildScript({ ...opts, part: 'tables' })).not.toContain(`-- ─── ${last}`);
      expect(buildScript({ ...opts, part: 'users' })).not.toContain(`-- ─── ${last}`);
      expect(buildScript({ ...opts })).toContain(`-- ─── ${last}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a clean slate drops only what the migrations make, after a check of the database name', () => {
    const text = buildScript({ schema: 'survey', appUser: 'survey_rw', reset: true });
    expect(text).toContain(
      "DECLARE @ConfirmDatabase sysname = N'<<name of the database to empty>>'",
    );
    expect(text).toContain('IF @ConfirmDatabase <> DB_NAME()');
    expect(text).toContain("IF OBJECT_ID(N'survey.__migrations', N'U') IS NULL");
    // Dropped inside the transaction, before the structure is made again.
    const begin = text.indexOf('BEGIN TRANSACTION');
    const drop = text.indexOf('Clean slate: drop');
    expect(begin).toBeLessThan(drop);
    expect(drop).toBeLessThan(text.indexOf('CREATE TABLE survey.tenants'));
    const targets = resetTargets('survey').map(([s, n]) => `${s}.${n}`);
    expect(targets).toEqual(
      expect.arrayContaining([
        'survey.tenants',
        'survey.__migrations',
        'survey.bi_dim_caso',
        'rls.tenant_predicate',
      ]),
    );
    expect(targets.every((t) => /^(survey|bi|rls)\.\w+$/.test(t))).toBe(true);
    expect(buildScript({ schema: 'survey' })).not.toContain('@ConfirmDatabase');
    expect(() => buildScript({ reset: true, part: 'users' })).toThrow(/--reset/);
    expect(() => buildScript({ reset: true, from: '0001' })).toThrow(/--from/);
  });

  it('refuses unsafe names and a reader that is the application user', () => {
    expect(() => buildScript({ schema: 'a]; DROP' })).toThrow();
    expect(() => buildScript({ appUser: 'x', readonlyUser: 'X' })).toThrow();
  });
});

/** Runs the file as a T-SQL client would: one batch, the passwords written in the DECLARE lines. */
describe.skipIf(!configured)('SQL Server: running the generated file', () => {
  const stamp = Date.now().toString(36);
  const name = `ws_script_${stamp}`;
  // The users are made from server logins, which every database of the server shares: names of
  // this run only, dropped at the end.
  const RW = `svs_rw_${stamp}`;
  const RO = `svs_ro_${stamp}`;
  const at = (database: string) => {
    const u = new URL(ADMIN_URL!);
    u.pathname = `/${database}`;
    return u.toString();
  };
  const master = createMssqlDb<Record<string, never>>(at('master'), { max: 1 });
  let db: ReturnType<typeof createMssqlDb<Record<string, never>>>;
  const run = async (text: string) => {
    // One connection and one batch, as a T-SQL client sends it (Kysely wraps each statement in a
    // procedure call, where the transaction could not span them).
    const conn = new Connection(parseMssqlUrl(at(name)));
    await new Promise<void>((ok, fail) => conn.connect((e) => (e ? fail(e) : ok())));
    try {
      await new Promise<void>((ok, fail) =>
        conn.execSqlBatch(new Request(text, (e) => (e ? fail(e) : ok()))),
      );
    } finally {
      conn.close();
    }
  };
  const withPasswords = (text: string) =>
    text
      .replace(`N'<<password of ${RW}>>'`, "N'Rw-Pass-4q9!Lm'")
      .replace(`N'<<password of ${RO}>>'`, "N'Ro-Pass-6t2!Xn'");
  const script = buildScript({ schema: 'survey', appUser: RW, readonlyUser: RO });

  beforeAll(async () => {
    await sql.raw(`CREATE DATABASE [${name}]`).execute(master);
    db = createMssqlDb<Record<string, never>>(at(name), { max: 1 });
  }, 60_000);
  afterAll(async () => {
    await db.destroy();
    await sql
      .raw(`ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE`)
      .execute(master);
    await sql.raw(`DROP DATABASE [${name}]`).execute(master);
    for (const u of [RW, RO])
      await sql.raw(`IF SUSER_ID(N'${u}') IS NOT NULL DROP LOGIN [${u}]`).execute(master);
    await master.destroy();
  });

  it('makes the tables, the users and the record, and refuses a second run', async () => {
    await run(withPasswords(script));
    const n = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM sys.tables
      WHERE SCHEMA_NAME(schema_id) = 'survey'`.execute(db);
    expect(Number(n.rows[0]!.n)).toBeGreaterThan(40);
    // Users for server logins of the same name, in a database that is not contained.
    const u = await sql<{
      name: string;
      s: string;
      login: string | null;
    }>`SELECT d.name, d.default_schema_name AS s, l.name AS login
      FROM sys.database_principals d LEFT JOIN sys.server_principals l ON l.sid = d.sid
      WHERE d.name IN (${RW}, ${RO}) ORDER BY d.name`.execute(db);
    expect(u.rows).toEqual([
      { name: RO, s: 'survey', login: RO },
      { name: RW, s: 'survey', login: RW },
    ]);
    const c = await sql<{
      c: number;
    }>`SELECT containment AS c FROM sys.databases WHERE name = DB_NAME()`.execute(db);
    expect(c.rows[0]!.c).toBe(0);
    const m = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM survey.__migrations`.execute(db);
    expect(Number(m.rows[0]!.n)).toBe(migrationFiles().length);
    await expect(run(withPasswords(script))).rejects.toThrow(/already applied/);
  }, 180_000);

  it('runs in two parts: the tables first, then the users and permissions, which can repeat', async () => {
    const two = `${name}_b`;
    await sql.raw(`CREATE DATABASE [${two}]`).execute(master);
    const opts = { schema: 'survey', appUser: RW, readonlyUser: RO } as const;
    const put = async (text: string) => {
      const conn = new Connection(parseMssqlUrl(at(two)));
      await new Promise<void>((ok, fail) => conn.connect((e) => (e ? fail(e) : ok())));
      try {
        await new Promise<void>((ok, fail) =>
          conn.execSqlBatch(new Request(withPasswords(text), (e) => (e ? fail(e) : ok()))),
        );
      } finally {
        conn.close();
      }
    };
    try {
      await expect(put(buildScript({ ...opts, part: 'users' }))).rejects.toThrow();
      await put(buildScript({ ...opts, part: 'tables' }));
      const other = createMssqlDb<Record<string, never>>(at(two), { max: 1 });
      try {
        const count = async () =>
          Number(
            (
              await sql<{
                n: number;
              }>`SELECT COUNT(*) AS n FROM sys.database_principals WHERE name IN (${RW}, ${RO})`.execute(
                other,
              )
            ).rows[0]!.n,
          );
        expect(await count()).toBe(0);
        await put(buildScript({ ...opts, part: 'users' }));
        await put(buildScript({ ...opts, part: 'users' }));
        expect(await count()).toBe(2);
        const grants = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM sys.database_permissions
          WHERE USER_NAME(grantee_principal_id) = ${RW} AND class = 1`.execute(other);
        expect(Number(grants.rows[0]!.n)).toBeGreaterThan(100);
      } finally {
        await other.destroy();
      }
    } finally {
      await sql
        .raw(`ALTER DATABASE [${two}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE`)
        .execute(master);
      await sql.raw(`DROP DATABASE [${two}]`).execute(master);
    }
  }, 240_000);

  it('a clean slate empties a half-made schema and makes it again, keeping what is not WanSurvey', async () => {
    const three = `${name}_c`;
    await sql.raw(`CREATE DATABASE [${three}]`).execute(master);
    const opts = { schema: 'survey', appUser: RW, readonlyUser: RO } as const;
    const put = async (text: string) => {
      const conn = new Connection(parseMssqlUrl(at(three)));
      await new Promise<void>((ok, fail) => conn.connect((e) => (e ? fail(e) : ok())));
      try {
        await new Promise<void>((ok, fail) =>
          conn.execSqlBatch(new Request(withPasswords(text), (e) => (e ? fail(e) : ok()))),
        );
      } finally {
        conn.close();
      }
    };
    const fresh = buildScript({ ...opts, reset: true });
    const confirmed = fresh.replace("N'<<name of the database to empty>>'", `N'${three}'`);
    const other = createMssqlDb<Record<string, never>>(at(three), { max: 1 });
    const count = async (q: string) =>
      Number((await sql.raw<{ n: number }>(q).execute(other)).rows[0]!.n);
    try {
      // A table of the same name in a schema WanSurvey did not make is never dropped.
      await put('CREATE SCHEMA survey; ');
      await put('CREATE TABLE survey.tenants (id int); CREATE TABLE survey.keep_me (id int);');
      await expect(put(confirmed)).rejects.toThrow(/no record of WanSurvey migrations/);
      expect(await count(`SELECT COUNT(*) AS n FROM sys.tables WHERE name = 'tenants'`)).toBe(1);
      await put('DROP TABLE survey.tenants;');
      // Made, then left half way: a table gone, a row of data, a leftover of an old schema.
      await put(confirmed);
      const tables = `SELECT COUNT(*) AS n FROM sys.tables WHERE SCHEMA_NAME(schema_id) = 'survey'`;
      const full = await count(tables);
      await put(`INSERT INTO survey.app_settings ([key], value) VALUES (N'k', N'v');
        DROP SECURITY POLICY survey.rls_analysis_inputs_isolation;
        DROP TABLE survey.analysis_inputs;`);
      await put('CREATE SCHEMA rls;');
      await put('CREATE FUNCTION rls.tenant_predicate() RETURNS int AS BEGIN RETURN 1 END;');
      // The name of the database is asked for.
      await expect(put(fresh)).rejects.toThrow(/name of this database/);
      await put(confirmed);
      expect(await count(tables)).toBe(full);
      expect(await count('SELECT COUNT(*) AS n FROM survey.app_settings')).toBe(0);
      expect(await count(`SELECT COUNT(*) AS n FROM sys.tables WHERE name = 'keep_me'`)).toBe(1);
      expect(await count(`SELECT COUNT(*) AS n FROM sys.schemas WHERE name = 'rls'`)).toBe(0);
      expect(await count('SELECT COUNT(*) AS n FROM survey.__migrations')).toBe(
        migrationFiles().length,
      );
      const grants = `SELECT COUNT(*) AS n FROM sys.database_permissions
        WHERE USER_NAME(grantee_principal_id) = '${RW}' AND class = 1`;
      expect(await count(grants)).toBeGreaterThan(100);
    } finally {
      await other.destroy();
      await sql
        .raw(`ALTER DATABASE [${three}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE`)
        .execute(master);
      await sql.raw(`DROP DATABASE [${three}]`).execute(master);
    }
  }, 300_000);
});
