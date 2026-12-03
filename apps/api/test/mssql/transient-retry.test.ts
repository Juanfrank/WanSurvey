import { ServiceUnavailableException } from '@nestjs/common';
import { sql } from 'kysely';
import request from 'supertest';
import * as Tedious from 'tedious';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Engine } from '../../src/db/engine.js';
import { mssqlNumber } from '../../src/db/mssql/connection.js';
import { MssqlDatabase, type MssqlTx } from '../../src/db/mssql/database.js';
import {
  APP_URL,
  bootstrap,
  configured,
  createProject,
  createTenant,
  createUser,
  type MssqlTestApp,
} from './harness.js';

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

const spidOf = async (tx: MssqlTx) =>
  Number((await sql<{ spid: number }>`SELECT @@SPID AS spid`.execute(tx)).rows[0]!.spid);

/** The context a transaction sees, and its connection. */
const contextOf = async (tx: MssqlTx) => {
  const r = await sql<{ spid: number; tenant: string | null; user: string | null }>`
    SELECT @@SPID AS spid,
      CAST(SESSION_CONTEXT(N'tenant_id') AS nvarchar(64)) AS tenant,
      CAST(SESSION_CONTEXT(N'user_id') AS nvarchar(64)) AS [user]`.execute(tx);
  const row = r.rows[0]!;
  return { spid: Number(row.spid), tenant: row.tenant?.toLowerCase() ?? null, user: row.user };
};

const lost = () => new Tedious.ConnectionError('Connection lost - read ECONNRESET', 'ESOCKET');

/**
 * The driver fails the next `times` statements whose text matches, as if the connection had been
 * lost before they were sent (nothing reaches the server).
 */
function failStatements(match: RegExp, times = Infinity) {
  const proto = Tedious.Connection.prototype;
  const exec = proto.execSql;
  let calls = 0;
  proto.execSql = function (this: Tedious.Connection, req: Tedious.Request) {
    const text = (req as unknown as { sqlTextOrProcedure?: string }).sqlTextOrProcedure ?? '';
    if (match.test(text) && calls < times) {
      calls++;
      const fail = (req as unknown as { callback: (e: Error) => void }).callback;
      process.nextTick(() => fail.call(req, lost()));
      return;
    }
    return exec.call(this, req);
  };
  return {
    calls: () => calls,
    restore: () => {
      proto.execSql = exec;
    },
  };
}

/** Transient errors (Azure SQL failing over, a connection lost) and SESSION_CONTEXT hygiene. */
describe.skipIf(!configured)('SQL Server: transient errors and the session context', () => {
  let t: MssqlTestApp;
  let db: MssqlDatabase;
  let tenant: { id: string };
  let user: { id: string };

  beforeAll(async () => {
    t = await bootstrap();
    db = t.app.get(Engine).sql;
    tenant = await createTenant(t.owner);
    user = await createUser(t.owner, tenant.id, [{ role: 'project_manager' }]);
  });
  afterAll(async () => {
    await t?.close();
  });

  it('runs a transaction again on another connection when its session is killed before COMMIT', async () => {
    const small = new MssqlDatabase(APP_URL!, { max: 2 });
    try {
      // Each try's session: marked by the first (SQL Server may give a new session the same
      // @@SPID, but CONTEXT_INFO ends with its session).
      const marks: (Buffer | null)[] = [];
      const out = await small.withTenant(tenant.id, async (tx) => {
        const mark = (await sql<{ m: Buffer | null }>`SELECT CONTEXT_INFO() AS m`.execute(tx))
          .rows[0]!.m;
        marks.push(mark);
        if (marks.length === 1) {
          await sql`SET CONTEXT_INFO 0x5735`.execute(tx);
          // An administrator ends the session, as a failover does.
          await sql.raw(`KILL ${await spidOf(tx)}`).execute(t.owner);
          await sleep(300);
        }
        return (await contextOf(tx)).tenant;
      });
      expect(out).toBe(tenant.id);
      // Tried twice, the second time on a new session (not marked).
      expect(marks).toEqual([null, null]);
      // The pool goes on serving.
      expect(await small.withTenant(tenant.id, async (tx) => (await contextOf(tx)).tenant)).toBe(
        tenant.id,
      );
    } finally {
      await small.destroy();
    }
  });

  it('waits longer each time, and answers 503 BUSY once the tries are spent', async () => {
    let runs = 0;
    const out = await db.withTenant(tenant.id, async () => {
      if (++runs < 3) throw Object.assign(new Error('Database not available'), { number: 40613 });
      return 'done';
    });
    expect(out).toBe('done');
    expect(runs).toBe(3);

    runs = 0;
    const started = Date.now();
    const err = await db
      .withTenant(tenant.id, async () => {
        runs++;
        throw Object.assign(new Error('Service busy'), { number: 40501 });
      })
      .catch((e: unknown) => e);
    // The first try and three more, after about 0.2 s, 0.8 s and 2 s.
    expect(runs).toBe(4);
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_250);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect((err as ServiceUnavailableException).getResponse()).toMatchObject({ code: 'BUSY' });
    expect(mssqlNumber((err as Error).cause)).toBe(40501);
  });

  it('does not run the work again when the answer to COMMIT is lost (it may have taken effect)', async () => {
    const project = await createProject(t.owner, tenant.id);
    const name = `renamed-${Date.now()}`;
    const proto = Tedious.Connection.prototype;
    const commit = proto.commitTransaction;
    // The commit reaches the server and takes effect; its answer is lost on the way back.
    proto.commitTransaction = function (this: Tedious.Connection, cb: (e?: Error) => void) {
      proto.commitTransaction = commit;
      return commit.call(this, () => cb(lost()));
    } as typeof commit;
    let runs = 0;
    try {
      const err = await db
        .withTenant(tenant.id, async (tx) => {
          runs++;
          await sql`UPDATE projects SET name = ${name} WHERE id = ${project}`.execute(tx);
        })
        .catch((e: unknown) => e);
      expect(runs).toBe(1);
      // Reported as it is, not as BUSY (which invites trying again).
      expect(err).not.toBeInstanceOf(ServiceUnavailableException);
      expect((err as { code?: string }).code).toBe('ESOCKET');
    } finally {
      proto.commitTransaction = commit;
    }
    const row = await sql<{
      name: string;
    }>`SELECT name FROM projects WHERE id = ${project}`.execute(t.owner);
    expect(row.rows[0]!.name).toBe(name);
  });

  it('closes a connection whose context could not be cleared, rather than pooling it again', async () => {
    const one = new MssqlDatabase(APP_URL!, { max: 1 });
    try {
      // The organisation pinned for the session (read only): the clearing at the end fails. The
      // session is marked (CONTEXT_INFO lasts as long as it does; SQL Server may give a new
      // session the same @@SPID).
      const err = await one
        .withTenant(tenant.id, async (tx) => {
          await sql`SET CONTEXT_INFO 0x5735`.execute(tx);
          await sql`EXEC sp_set_session_context @key = N'tenant_id', @value = ${tenant.id}, @read_only = 1`.execute(
            tx,
          );
        })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(mssqlNumber(err)).toBe(15664);
      // The pool's only connection is a new one, without the organisation.
      const after = await one.withUser(user.id, async (tx) => ({
        ...(await contextOf(tx)),
        marked: (await sql<{ m: Buffer | null }>`SELECT CONTEXT_INFO() AS m`.execute(tx)).rows[0]!
          .m,
      }));
      expect(after.marked).toBeNull();
      expect(after.tenant).toBeNull();
      expect(after.user?.toLowerCase()).toBe(user.id);
    } finally {
      await one.destroy();
    }
  });

  it('starts every transaction with both keys set, so none sees an organisation left behind', async () => {
    const one = new MssqlDatabase(APP_URL!, { max: 1 });
    try {
      const first = await one.withTenant(tenant.id, contextOf, user.id);
      expect(first.tenant).toBe(tenant.id);
      // Work outside a transaction leaves the organisation on the pool's only connection.
      await sql`EXEC sp_set_session_context @key = N'tenant_id', @value = ${tenant.id}`.execute(
        one.db,
      );
      const asUser = await one.withUser(user.id, async (tx) => ({
        ...(await contextOf(tx)),
        projects: Number(
          (await sql<{ n: number }>`SELECT COUNT(*) AS n FROM projects`.execute(tx)).rows[0]!.n,
        ),
      }));
      // The same connection, and nothing of the organisation.
      expect(asUser.spid).toBe(first.spid);
      expect(asUser.tenant).toBeNull();
      expect(asUser.projects).toBe(0);
      // A public link that matches nothing sees no organisation either, nor the last person.
      await sql`EXEC sp_set_session_context @key = N'tenant_id', @value = ${tenant.id}`.execute(
        one.db,
      );
      const unknown = await one.withTenantOf('open_link_by_slug', 'no-such-link', (tx) =>
        contextOf(tx),
      );
      expect(unknown.spid).toBe(first.spid);
      expect(unknown).toMatchObject({ tenant: null, user: null });
    } finally {
      await one.destroy();
    }
  });

  it('tries a read outside a transaction again after a connection is lost', async () => {
    const stub = failStatements(/auth_user_by_email/, 2);
    try {
      expect(await db.userByEmail('nobody@example.org')).toBeNull();
      expect(stub.calls()).toBe(2);
    } finally {
      stub.restore();
    }
  });

  it('never repeats a count of attempts', async () => {
    const stub = failStatements(/account_attempt/, 1);
    try {
      const err = await db.accountAttempt(user.id, 5, 60).catch((e: unknown) => e);
      expect((err as { code?: string }).code).toBe('ESOCKET');
      expect(stub.calls()).toBe(1);
    } finally {
      stub.restore();
    }
  });

  it('answers a request 503 BUSY with Retry-After when the database stays unavailable', async () => {
    const stub = failStatements(/auth_user_by_email/);
    try {
      const res = await request(t.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: 'nobody@example.org', password: 'not the password' });
      expect(res.status).toBe(503);
      expect(res.headers['retry-after']).toBe('2');
      expect(res.body).toMatchObject({ code: 'BUSY' });
      expect(stub.calls()).toBe(4);
    } finally {
      stub.restore();
    }
  }, 30_000);
});
