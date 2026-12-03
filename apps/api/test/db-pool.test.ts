import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMssqlDb, isPoolBusy, PoolBusyError } from '../src/db/mssql/connection.js';
import { MssqlProbe } from '../src/db/mssql/probe.js';
import {
  checkNotNested,
  inTransactionScope,
  NestedTransactionError,
  outsideTransaction,
} from '../src/db/mssql/tx-scope.js';

/** A server that takes connections and never answers (a database that hangs). */
let silent: Server;
let silentPort = 0;
const sockets: Socket[] = [];
/** A port nothing listens on (a database that is down). */
let closedPort = 0;

beforeAll(async () => {
  silent = createServer((s) => sockets.push(s));
  await new Promise<void>((ok) => silent.listen(0, '127.0.0.1', ok));
  silentPort = (silent.address() as AddressInfo).port;
  const probe = createServer();
  await new Promise<void>((ok) => probe.listen(0, '127.0.0.1', ok));
  closedPort = (probe.address() as AddressInfo).port;
  await new Promise<void>((ok) => probe.close(() => ok()));
});
afterAll(async () => {
  for (const s of sockets) s.destroy();
  await new Promise<void>((ok) => silent.close(() => ok()));
});

const url = (port: number) => `mssql://u:p@127.0.0.1:${port}/db?encrypt=false`;

describe('a transaction inside another of the same pool', () => {
  it('is refused while the outer one is open, in the tests and in development', async () => {
    const pool = {};
    await inTransactionScope(pool, async () => {
      expect(() => checkNotNested(pool)).toThrow(NestedTransactionError);
      // Another pool's connection holds nothing of this one.
      expect(() => checkNotNested({})).not.toThrow();
      // Work of its own, started from inside, is let through.
      outsideTransaction(() => expect(() => checkNotNested(pool)).not.toThrow());
    });
    expect(() => checkNotNested(pool)).not.toThrow();
  });

  it('is only logged in production, where the work goes on', async () => {
    const pool = {};
    const was = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await inTransactionScope(pool, async () => {
        expect(() => checkNotNested(pool)).not.toThrow();
      });
    } finally {
      process.env.NODE_ENV = was;
    }
  });

  it('is not flagged once the outer transaction has ended (work it left running)', async () => {
    const pool = {};
    let later!: Promise<void>;
    await inTransactionScope(pool, async () => {
      later = new Promise((ok) => setTimeout(ok, 20)).then(() => checkNotNested(pool));
    });
    await expect(later).resolves.toBeUndefined();
  });

  it('is caught where the pool hands out a connection, before it waits for one', async () => {
    const scope = {};
    const db = createMssqlDb(url(closedPort), { max: 1, acquireTimeoutMs: 5_000, scope });
    try {
      const started = Date.now();
      await expect(
        inTransactionScope(scope, () => sql`SELECT 1`.execute(db)),
      ).rejects.toBeInstanceOf(NestedTransactionError);
      expect(Date.now() - started).toBeLessThan(1_000);
    } finally {
      await db.destroy();
    }
  });
});

describe('a pool with no connection to give', () => {
  it('fails with PoolBusyError once the wait for a connection runs out', async () => {
    const db = createMssqlDb(url(closedPort), { max: 1, acquireTimeoutMs: 400 });
    try {
      const started = Date.now();
      const err = await sql`SELECT 1`.execute(db).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PoolBusyError);
      expect(isPoolBusy(err)).toBe(true);
      // It says why no connection could be opened.
      expect((err as Error).message).toMatch(/came free in time: .*connect/i);
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      await db.destroy();
    }
  });
});

describe('the health check’s own connection', () => {
  it('answers "down" at once when the database refuses connections', async () => {
    const probe = new MssqlProbe(url(closedPort), 'test-health', 1_000);
    try {
      expect(await probe.probe()).toBe(false);
    } finally {
      await probe.close();
    }
  });

  it('answers "down" within its time when the database does not answer', async () => {
    const probe = new MssqlProbe(url(silentPort), 'test-health', 500);
    try {
      const started = Date.now();
      // Checks at the same moment share one.
      const [a, b] = await Promise.all([probe.probe(), probe.probe()]);
      expect([a, b]).toEqual([false, false]);
      expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
      await probe.close();
    }
  });
});
