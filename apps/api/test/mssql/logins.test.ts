import { readFileSync } from 'node:fs';
import { sql } from 'kysely';
import { Connection, Request } from 'tedious';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMssqlDb, parseMssqlUrl } from '../../src/db/mssql/connection.js';
import { runMssqlMigrations } from '../../src/db/mssql/migrate.js';
import { buildScript } from '../../src/db/mssql/script.js';
import { ADMIN_URL, APP_URL, configured } from './harness.js';

type Db = ReturnType<typeof createMssqlDb<Record<string, never>>>;

/**
 * The users of the application without contained database authentication: on SQL Server they are
 * made from server logins, by an owner that is no sysadmin, in databases that are not contained.
 * Logins belong to the server, so every name here is of this run only, and dropped at the end.
 */
describe.skipIf(!configured)('SQL Server: users from server logins, no containment', () => {
  const stamp = Date.now().toString(36);
  const SCHEMA = 'survey';
  const OWNER = `lg_own_${stamp}`; // with ALTER ANY LOGIN
  const PLAIN = `lg_pln_${stamp}`; // without it
  const OWNER_PW = 'Own-Pass-3k8!Wq';
  const PW = 'App-Pass-5m1!Zr';
  const PW2 = 'App-Pass-9x4!Hd';
  const db = { a: `ws_lg_a_${stamp}`, b: `ws_lg_b_${stamp}`, c: `ws_lg_c_${stamp}` };
  const user = (k: string) => `lg_${k}_${stamp}`;
  const logins = [
    OWNER,
    PLAIN,
    ...['a_rw', 'a_ro', 'b_rw', 'b_ro', 'c_rw', 'c_ro', 'e_rw'].map(user),
  ];
  const at = (database: string, name?: string, pw?: string) => {
    const u = new URL(ADMIN_URL!);
    u.pathname = `/${database}`;
    if (name) {
      u.username = name;
      u.password = pw ?? '';
    }
    return u.toString();
  };
  const appAt = (database: string, name: string, pw: string) => {
    const u = new URL(APP_URL!);
    u.pathname = `/${database}`;
    u.username = name;
    u.password = pw;
    return u.toString();
  };
  let master: Db;
  const run = (text: string, on: Db = master) => sql.raw(text).execute(on);
  const rows = async <T>(text: string, on: Db = master) =>
    ((await run(text, on)) as { rows: T[] }).rows;
  /** One batch on one connection, as a T-SQL client sends a file. */
  const batch = async (url: string, text: string) => {
    const conn = new Connection(parseMssqlUrl(url));
    await new Promise<void>((ok, fail) => conn.connect((e) => (e ? fail(e) : ok())));
    try {
      await new Promise<void>((ok, fail) =>
        conn.execSqlBatch(new Request(text, (e) => (e ? fail(e) : ok()))),
      );
    } finally {
      conn.close();
    }
  };
  /** Signs in as a user and counts a table (0 rows under the security policy, but no error). */
  const signIn = async (url: string, table = 'tenants') => {
    const c = createMssqlDb<Record<string, never>>(url, { max: 1 });
    try {
      const r = await rows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`, c);
      return Number(r[0]!.n);
    } finally {
      await c.destroy();
    }
  };
  const setting = async () =>
    Number(
      (
        await rows<{ v: number }>(
          `SELECT CAST(value_in_use AS int) AS v FROM sys.configurations WHERE name = 'contained database authentication'`,
        )
      )[0]!.v,
    );
  let settingBefore = 0;

  beforeAll(async () => {
    master = createMssqlDb<Record<string, never>>(at('master'), { max: 1 });
    settingBefore = await setting();
    for (const l of [OWNER, PLAIN])
      await run(`CREATE LOGIN [${l}] WITH PASSWORD = '${OWNER_PW}', CHECK_POLICY = ON`);
    await run(`GRANT ALTER ANY LOGIN TO [${OWNER}]`);
    for (const [k, d] of Object.entries(db)) {
      await run(`CREATE DATABASE [${d}]`);
      await run(`ALTER AUTHORIZATION ON DATABASE::[${d}] TO [${k === 'c' ? PLAIN : OWNER}]`);
    }
  }, 60_000);
  afterAll(async () => {
    for (const d of Object.values(db)) {
      await run(`ALTER DATABASE [${d}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE`);
      await run(`DROP DATABASE [${d}]`);
    }
    for (const l of logins) await run(`IF SUSER_ID(N'${l}') IS NOT NULL DROP LOGIN [${l}]`);
    await master.destroy();
  });

  it('(a) runs the generated files as an owner with ALTER ANY LOGIN, and the users sign in', async () => {
    const opts = { schema: SCHEMA, appUser: user('a_rw'), readonlyUser: user('a_ro') };
    const fill = (text: string, pw: string) => text.replace(/N'<<password of \w+>>'/g, `N'${pw}'`);
    const owner = at(db.a, OWNER, OWNER_PW);
    await batch(owner, buildScript({ ...opts, part: 'tables' }));
    await batch(owner, fill(buildScript({ ...opts, part: 'users' }), PW));
    expect(await signIn(appAt(db.a, user('a_rw'), PW))).toBe(0);
    expect(await signIn(appAt(db.a, user('a_ro'), PW), 'bi_lector_dim_proyecto')).toBe(0);
    await expect(signIn(appAt(db.a, user('a_ro'), PW))).rejects.toThrow(/permission/i);
    const u = await rows<{ name: string; login: string; auth: number; s: string }>(
      `SELECT d.name, l.name AS login, d.authentication_type AS auth, d.default_schema_name AS s
       FROM [${db.a}].sys.database_principals d JOIN sys.server_principals l ON l.sid = d.sid
       WHERE d.name LIKE N'lg[_]a[_]%' ORDER BY d.name`,
    );
    expect(u).toEqual([
      { name: user('a_ro'), login: user('a_ro'), auth: 1, s: SCHEMA },
      { name: user('a_rw'), login: user('a_rw'), auth: 1, s: SCHEMA },
    ]);
    // Again with another password: ALTER LOGIN sets it, the user stays.
    await batch(owner, fill(buildScript({ ...opts, part: 'users' }), PW2));
    expect(await signIn(appAt(db.a, user('a_rw'), PW2))).toBe(0);
    await expect(signIn(appAt(db.a, user('a_rw'), PW))).rejects.toThrow(/Login failed/i);
    const c = await rows<{ c: number }>(
      `SELECT containment AS c FROM sys.databases WHERE name = N'${db.a}'`,
    );
    expect(c[0]!.c).toBe(0);
    expect(await setting()).toBe(settingBefore);
  }, 240_000);

  it('(b) migrates with DATABASE_MANAGE_USERS=true: logins and users for them, and the application works', async () => {
    const owner = at(db.b, OWNER, OWNER_PW);
    const app = appAt(db.b, user('b_rw'), PW);
    const ro = appAt(db.b, user('b_ro'), PW);
    await runMssqlMigrations(owner, app, { schema: SCHEMA, readonlyUrl: ro, manageUsers: true });
    expect(await signIn(app)).toBe(0);
    expect(await signIn(ro, 'bi_lector_dim_proyecto')).toBe(0);
    const l = await rows<{ name: string; db: string }>(
      `SELECT name, default_database_name AS db FROM sys.server_principals WHERE name IN (N'${user('b_rw')}', N'${user('b_ro')}') ORDER BY name`,
    );
    expect(l).toEqual([
      { name: user('b_ro'), db: db.b },
      { name: user('b_rw'), db: db.b },
    ]);
    // The password of the URL wins at the next run.
    await runMssqlMigrations(owner, appAt(db.b, user('b_rw'), PW2), {
      schema: SCHEMA,
      readonlyUrl: ro,
      manageUsers: true,
    });
    expect(await signIn(appAt(db.b, user('b_rw'), PW2))).toBe(0);
    expect(await setting()).toBe(settingBefore);
    // A user name that is a login with server permissions is never taken over.
    await expect(
      runMssqlMigrations(owner, appAt(db.b, OWNER, PW), { schema: SCHEMA, manageUsers: true }),
    ).rejects.toThrow(/not a plain SQL login/);
    // A disabled login is not taken: the application could not sign in with it.
    await run(`ALTER LOGIN [${user('b_ro')}] DISABLE`);
    await expect(
      runMssqlMigrations(owner, app, { schema: SCHEMA, readonlyUrl: ro, manageUsers: true }),
    ).rejects.toThrow(/is disabled/);
    await run(`ALTER LOGIN [${user('b_ro')}] ENABLE`);
    // An orphaned user (its login dropped, as after a restore on another server) is tied to the
    // login made again with its name, and keeps its grants.
    await run(`DROP LOGIN [${user('b_rw')}]`);
    await runMssqlMigrations(owner, app, { schema: SCHEMA, readonlyUrl: ro, manageUsers: true });
    expect(await signIn(app)).toBe(0);
  }, 300_000);

  it('runs the scripts of infra/sql by hand: 03 makes, 04 checks and 05 drops users and logins', async () => {
    const file = (n: string) =>
      readFileSync(new URL(`../../../../infra/sql/${n}`, import.meta.url), 'utf8')
        .replace("N'survey_rw'", `N'${user('b_rw')}'`)
        .replace("N'survey_ro'", `N'${user('b_ro')}'`)
        .replace(/N'<<password of the [\w/-]+ user>>'/g, `N'${PW}'`);
    const owner = at(db.b, OWNER, OWNER_PW);
    await batch(owner, file('03-users.sql'));
    await batch(owner, file('04-check-permissions.sql'));
    expect(await signIn(appAt(db.b, user('b_rw'), PW))).toBe(0);
    // 05 refuses the read/write user, and drops the reader with its login.
    await expect(
      batch(owner, file('05-drop-users.sql').replace(`N'${user('b_ro')}'`, `N'${user('b_rw')}'`)),
    ).rejects.toThrow(/read\/write user/);
    await batch(owner, file('05-drop-users.sql'));
    expect(
      await rows(`SELECT 1 AS x FROM sys.server_principals WHERE name = N'${user('b_ro')}'`),
    ).toEqual([]);
    // Made again by 03 (with the grants of the reader).
    await batch(owner, file('03-users.sql'));
    expect(await signIn(appAt(db.b, user('b_ro'), PW), 'bi_lector_dim_proyecto')).toBe(0);
    await batch(owner, file('04-check-permissions.sql'));
  }, 240_000);

  it('(c) says clearly what is missing when the owner lacks ALTER ANY LOGIN, and makes nothing', async () => {
    const owner = at(db.c, PLAIN, OWNER_PW);
    const app = appAt(db.c, user('c_rw'), PW);
    const ro = appAt(db.c, user('c_ro'), PW);
    await expect(
      runMssqlMigrations(owner, app, { schema: SCHEMA, readonlyUrl: ro, manageUsers: true }),
    ).rejects.toThrow(/lacks the server permission ALTER ANY LOGIN.*DATABASE_MANAGE_USERS=false/);
    const opts = { schema: SCHEMA, appUser: user('c_rw'), readonlyUser: user('c_ro') };
    await batch(owner, buildScript({ ...opts, part: 'tables' }));
    await expect(
      batch(
        owner,
        buildScript({ ...opts, part: 'users' }).replace(/N'<<password of \w+>>'/g, `N'${PW}'`),
      ),
    ).rejects.toThrow(/ALTER ANY LOGIN/);
    const made = await rows<{ n: number }>(
      `SELECT COUNT(*) AS n FROM sys.server_principals WHERE name IN (N'${user('c_rw')}', N'${user('c_ro')}')`,
    );
    expect(Number(made[0]!.n)).toBe(0);
  }, 240_000);

  it('(d) with DATABASE_MANAGE_USERS=false the DBA makes the logins and users, and the owner needs no server permission', async () => {
    const dba = createMssqlDb<Record<string, never>>(at(db.c), { max: 1 });
    try {
      for (const u of [user('c_rw'), user('c_ro')]) {
        await run(`CREATE LOGIN [${u}] WITH PASSWORD = '${PW}', CHECK_POLICY = ON`);
        await run(`CREATE USER [${u}] FOR LOGIN [${u}] WITH DEFAULT_SCHEMA = [${SCHEMA}]`, dba);
      }
    } finally {
      await dba.destroy();
    }
    const owner = at(db.c, PLAIN, OWNER_PW);
    const app = appAt(db.c, user('c_rw'), PW);
    const ro = appAt(db.c, user('c_ro'), PW);
    // The tables are already there from the file of (c): the migrations take them as made.
    await batch(
      owner,
      buildScript({
        schema: SCHEMA,
        appUser: user('c_rw'),
        readonlyUser: user('c_ro'),
        usersByDba: true,
        part: 'users',
      }),
    );
    await runMssqlMigrations(owner, app, { schema: SCHEMA, readonlyUrl: ro, manageUsers: false });
    expect(await signIn(app)).toBe(0);
    expect(await signIn(ro, 'bi_lector_dim_proyecto')).toBe(0);
  }, 240_000);

  it('(e) keeps migrating a database made before, with contained users, with no server permission', async () => {
    const d = `ws_lg_e_${stamp}`;
    const rw = user('e_rw');
    // An installation of an older release: the setting on, the database partially contained, and the
    // users contained (a password in the database, no login).
    if (settingBefore === 0)
      await run(`EXEC sp_configure 'contained database authentication', 1; RECONFIGURE;`);
    try {
      await run(`CREATE DATABASE [${d}] CONTAINMENT = PARTIAL`);
      await run(`ALTER AUTHORIZATION ON DATABASE::[${d}] TO [${PLAIN}]`);
      const owner = at(d, PLAIN, OWNER_PW);
      const o = createMssqlDb<Record<string, never>>(owner, { max: 1 });
      try {
        await run(`CREATE SCHEMA [${SCHEMA}] AUTHORIZATION dbo`, o);
        await run(`CREATE USER [${rw}] WITH PASSWORD = '${PW}', DEFAULT_SCHEMA = [${SCHEMA}]`, o);
      } finally {
        await o.destroy();
      }
      // The owner has no ALTER ANY LOGIN: a contained user needs none, and stays contained.
      await runMssqlMigrations(owner, appAt(d, rw, PW2), { schema: SCHEMA, manageUsers: true });
      await runMssqlMigrations(owner, appAt(d, rw, PW2), { schema: SCHEMA, manageUsers: true });
      expect(await signIn(appAt(d, rw, PW2))).toBe(0);
      const u = await rows<{ auth: number }>(
        `SELECT authentication_type AS auth FROM [${d}].sys.database_principals WHERE name = N'${rw}'`,
      );
      expect(u).toEqual([{ auth: 2 }]);
      expect(await rows(`SELECT 1 AS x FROM sys.server_principals WHERE name = N'${rw}'`)).toEqual(
        [],
      );
      // The block of 02-migrate.md that moves a contained user to a login, grants and all.
      const doc = readFileSync(
        new URL('../../../../infra/sql/02-migrate.md', import.meta.url),
        'utf8',
      );
      const block = /## From contained users to logins[\s\S]*?```sql\n([\s\S]*?)```/
        .exec(doc)![1]!
        .replace("N'survey_rw'", `N'${rw}'`)
        .replace("N'<password of DATABASE_URL>'", `N'${PW2}'`);
      const grants = `SELECT COUNT(*) AS n FROM [${d}].sys.database_permissions WHERE grantee_principal_id = (SELECT principal_id FROM [${d}].sys.database_principals WHERE name = N'${rw}')`;
      const before = Number((await rows<{ n: number }>(grants))[0]!.n);
      expect(before).toBeGreaterThan(100);
      await batch(at(d), block);
      expect(Number((await rows<{ n: number }>(grants))[0]!.n)).toBe(before);
      const now = await rows<{ auth: number; login: string; s: string }>(
        `SELECT authentication_type AS auth, SUSER_SNAME(sid) AS login, default_schema_name AS s FROM [${d}].sys.database_principals WHERE name LIKE N'lg[_]e[_]%'`,
      );
      expect(now).toEqual([{ auth: 1, login: rw, s: SCHEMA }]);
      expect(await signIn(appAt(d, rw, PW2))).toBe(0);
    } finally {
      await run(
        `IF DB_ID(N'${d}') IS NOT NULL BEGIN ALTER DATABASE [${d}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${d}]; END`,
      );
      if (settingBefore === 0)
        // (WITH OVERRIDE: other contained databases may be on the server.)
        await run(
          `EXEC sp_configure 'contained database authentication', 0; RECONFIGURE WITH OVERRIDE;`,
        );
    }
  }, 300_000);
});
