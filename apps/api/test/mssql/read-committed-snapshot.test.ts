import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMssqlDb } from '../../src/db/mssql/connection.js';
import { ensureReadCommittedSnapshot } from '../../src/db/mssql/migrate.js';
import { ADMIN_URL, configured } from './harness.js';

type Db = ReturnType<typeof createMssqlDb<Record<string, never>>>;

/**
 * READ_COMMITTED_SNAPSHOT turned on after the migrations (outside their transaction): only when it
 * is off, only by a login that may, not while another process migrates, and never failing the
 * migration. In a database of its own, which starts with it off as on SQL Server.
 */
describe.skipIf(!configured)('SQL Server: READ_COMMITTED_SNAPSHOT after the migrations', () => {
  const stamp = Date.now().toString(36);
  const DB = `ws_rcsi_${stamp}`;
  const PLAIN = `rcsi_${stamp}`;
  const PW = 'Rcsi-Pass-7q2!Lm';
  const at = (database: string, name?: string, pw?: string) => {
    const u = new URL(ADMIN_URL!);
    u.pathname = `/${database}`;
    if (name) {
      u.username = name;
      u.password = pw ?? '';
    }
    return u.toString();
  };
  let master: Db;
  const on = async () =>
    Number(
      (
        await sql<{ v: number }>`SELECT CAST(is_read_committed_snapshot_on AS int) AS v
          FROM sys.databases WHERE name = ${DB}`.execute(master)
      ).rows[0]!.v,
    );
  const ensure = async (url: string) => {
    const db = createMssqlDb<Record<string, never>>(url, { max: 1 });
    try {
      return await ensureReadCommittedSnapshot(db);
    } finally {
      await db.destroy();
    }
  };

  beforeAll(async () => {
    master = createMssqlDb<Record<string, never>>(at('master'), { max: 1 });
    await sql.raw(`CREATE DATABASE [${DB}]`).execute(master);
    await sql.raw(`CREATE LOGIN [${PLAIN}] WITH PASSWORD = '${PW}'`).execute(master);
    const owner = createMssqlDb<Record<string, never>>(at(DB), { max: 1 });
    try {
      await sql.raw(`CREATE USER [${PLAIN}] FOR LOGIN [${PLAIN}]`).execute(owner);
    } finally {
      await owner.destroy();
    }
  }, 60_000);
  afterAll(async () => {
    await sql
      .raw(
        `IF DB_ID(N'${DB}') IS NOT NULL BEGIN ALTER DATABASE [${DB}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${DB}]; END;
         IF SUSER_ID(N'${PLAIN}') IS NOT NULL DROP LOGIN [${PLAIN}];`,
      )
      .execute(master);
    await master.destroy();
  });

  it('leaves it to the DBA without the permission, stands aside while another migrates, turns it on once', async () => {
    expect(await on()).toBe(0);
    // A login without ALTER on the database: a warning, no error, nothing changed.
    expect(await ensure(at(DB, PLAIN, PW))).toBe('no-permission');
    expect(await on()).toBe(0);
    const other = createMssqlDb<Record<string, never>>(at(DB), { max: 1 });
    try {
      // Another process holding the migrations' lock: left for the next start.
      await other.connection().execute(async (c) => {
        await sql`EXEC sp_getapplock @Resource = N'wansurvey.migrations', @LockMode = N'Exclusive',
          @LockOwner = N'Session', @LockTimeout = 0`.execute(c);
        expect(await ensure(at(DB))).toBe('busy');
        await sql`EXEC sp_releaseapplock @Resource = N'wansurvey.migrations', @LockOwner = N'Session'`.execute(
          c,
        );
      });
      expect(await on()).toBe(0);
      // The owner turns it on, with that other session still connected (idle, left alone).
      expect(await ensure(at(DB))).toBe('enabled');
      expect((await sql<{ x: number }>`SELECT 1 AS x`.execute(other)).rows).toEqual([{ x: 1 }]);
    } finally {
      await other.destroy();
    }
    expect(await on()).toBe(1);
    // Again: already on, nothing to do.
    expect(await ensure(at(DB))).toBe('already');
    expect(await ensure(at(DB, PLAIN, PW))).toBe('already');
    expect(await on()).toBe(1);
  });
});
