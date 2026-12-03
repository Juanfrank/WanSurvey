import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetConfigCache } from '../../src/config.js';
import { Engine } from '../../src/db/engine.js';
import { MssqlDatabase } from '../../src/db/mssql/database.js';
import { NestedTransactionError } from '../../src/db/mssql/tx-scope.js';
import { bootstrap, configured, createTenant, type MssqlTestApp } from './harness.js';

/** Holds `n` connections of the pool until `release` is called. */
async function hold(db: MssqlDatabase, n: number) {
  let release!: () => void;
  const until = new Promise<void>((ok) => (release = ok));
  const taken: Promise<void>[] = [];
  const done: Promise<void>[] = [];
  for (let i = 0; i < n; i++) {
    let took!: () => void;
    taken.push(new Promise<void>((ok) => (took = ok)));
    done.push(
      db.db.transaction().execute(async (tx) => {
        await sql`SELECT 1 AS one`.execute(tx);
        took();
        await until;
      }),
    );
  }
  await Promise.all(taken);
  return async () => {
    release();
    await Promise.all(done);
  };
}

describe.skipIf(!configured)('SQL Server: a pool with every connection busy', () => {
  let t: MssqlTestApp;
  let db: MssqlDatabase;
  let tenant: { id: string };

  beforeAll(async () => {
    process.env.DB_POOL_MAX = '2';
    resetConfigCache();
    t = await bootstrap();
    db = t.app.get(Engine).sql;
    tenant = await createTenant(t.owner);
  });
  afterAll(async () => {
    await t?.close();
    delete process.env.DB_POOL_MAX;
    resetConfigCache();
  });

  it('answers a request that finds no connection 503 BUSY with Retry-After, within the wait (8 s)', async () => {
    const release = await hold(db, 2);
    try {
      const started = Date.now();
      const res = await request(t.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: 'nobody@example.org', password: 'not the password' });
      const took = Date.now() - started;
      expect(res.status).toBe(503);
      expect(res.headers['retry-after']).toBe('2');
      expect(res.body).toMatchObject({ code: 'BUSY' });
      expect(took).toBeGreaterThanOrEqual(7_000);
      expect(took).toBeLessThan(11_000);
    } finally {
      await release();
    }
    // With connections free again, the same request is answered as usual.
    const after = await request(t.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@example.org', password: 'not the password' });
    expect(after.status).toBe(401);
  }, 30_000);

  it('answers /health at once, with the database up, while the pool is exhausted', async () => {
    const release = await hold(db, 2);
    try {
      const started = Date.now();
      const res = await request(t.app.getHttpServer()).get('/health');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok', db: true });
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      await release();
    }
  }, 30_000);

  it('names its sessions after the process', async () => {
    const app = await db.withTenant(tenant.id, async (tx) => {
      const r = await sql<{ app: string }>`SELECT APP_NAME() AS app`.execute(tx);
      return r.rows[0]!.app;
    });
    expect(app).toBe('wansurvey-api');
  });

  it('refuses a transaction opened inside another (it would hold two connections)', async () => {
    let inner = false;
    const err = await db
      .withTenant(tenant.id, async () => {
        await db.withTenant(tenant.id, async () => {
          inner = true;
        });
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NestedTransactionError);
    expect(inner).toBe(false);
    // The pool is whole afterwards: both connections serve again.
    await Promise.all([
      db.withTenant(tenant.id, (tx) => sql`SELECT 1 AS one`.execute(tx)),
      db.withTenant(tenant.id, (tx) => sql`SELECT 1 AS one`.execute(tx)),
    ]);
  });
});

describe.skipIf(!configured)('SQL Server: the health check of a database that is down', () => {
  it('answers "down" within 3 s', async () => {
    // A port nothing listens on, as a database that went away.
    const down = new MssqlDatabase('mssql://u:p@127.0.0.1:1/db?encrypt=false', { max: 1 });
    try {
      const started = Date.now();
      expect(await down.probe()).toBe(false);
      expect(Date.now() - started).toBeLessThan(3_500);
    } finally {
      await down.destroy();
    }
  });
});
