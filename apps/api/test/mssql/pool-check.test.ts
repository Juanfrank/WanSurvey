import { sql } from 'kysely';
import * as Tedious from 'tedious';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMssqlDb } from '../../src/db/mssql/connection.js';
import { MssqlDatabase } from '../../src/db/mssql/database.js';
import { ADMIN_URL, APP_URL, configured } from './harness.js';

/** Counts the `select 1` Kysely sends to check a pooled connection before handing it out. */
function countChecks() {
  const proto = Tedious.Connection.prototype;
  const exec = proto.execSql;
  let checks = 0;
  proto.execSql = function (this: Tedious.Connection, req: Tedious.Request) {
    const text = (req as unknown as { sqlTextOrProcedure?: string }).sqlTextOrProcedure ?? '';
    if (/^select 1$/.test(text)) checks++;
    return exec.call(this, req);
  };
  return {
    checks: () => checks,
    restore: () => {
      proto.execSql = exec;
    },
  };
}

/** The pool's check before it hands out a connection (one round trip): only when needed. */
describe.skipIf(!configured)('SQL Server: the check of a pooled connection', () => {
  let db: MssqlDatabase;
  let count: ReturnType<typeof countChecks>;
  const spid = () =>
    db.withUser('00000000-0000-0000-0000-000000000000', async (tx) =>
      Number((await sql<{ s: number }>`SELECT @@SPID AS s`.execute(tx)).rows[0]!.s),
    );

  beforeEach(async () => {
    db = new MssqlDatabase(APP_URL!, { max: 1 });
    await spid();
    count = countChecks();
  });
  afterEach(async () => {
    count.restore();
    vi.restoreAllMocks();
    await db.destroy();
  });

  it('is skipped for a connection that came back moments ago from work that went well', async () => {
    const first = await spid();
    expect(await spid()).toBe(first);
    expect(count.checks()).toBe(0);
  });

  it('runs after a statement failed on the connection, and after it sat idle a while', async () => {
    const err = await db
      .withUser('00000000-0000-0000-0000-000000000000', (tx) => sql`SELECT 1 / 0 AS x`.execute(tx))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    await spid();
    expect(count.checks()).toBe(1);
    // The check passed: the next one goes without.
    await spid();
    expect(count.checks()).toBe(1);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 11_000);
    await spid();
    expect(count.checks()).toBe(2);
  });

  it('runs at once for a connection the server closed, which is then replaced', async () => {
    const first = await spid();
    const admin = createMssqlDb(ADMIN_URL!, { max: 1 });
    try {
      await sql.raw(`KILL ${first}`).execute(admin);
    } finally {
      await admin.destroy();
    }
    await new Promise((ok) => setTimeout(ok, 300));
    // Within the 10 s, but the driver's connection is gone: checked (at most one round trip),
    // dropped, and a new one, so a statement sent without any retry goes through.
    const r = await sql<{ s: number }>`SELECT @@SPID AS s`.execute(db.db);
    expect(Number(r.rows[0]!.s)).toBeGreaterThan(0);
    expect(count.checks()).toBeLessThanOrEqual(1);
  });
});
