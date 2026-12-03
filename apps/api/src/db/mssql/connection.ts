import { Kysely, MssqlDialect, type DatabaseConnection, type Driver } from 'kysely';
import * as Tarn from 'tarn';
import * as Tedious from 'tedious';
import { log } from '../../common/log.js';
import { checkNotNested } from './tx-scope.js';

export interface MssqlOptions {
  /** Connections in the pool. */
  max?: number;
  /** A statement running longer than this fails (ms); 0: no limit. */
  requestTimeoutMs?: number;
  connectTimeoutMs?: number;
  /**
   * How long a statement may wait for a lock (ms). Every statement is sent with
   * `SET LOCK_TIMEOUT n;` in front: Kysely runs each one through `sp_executesql`, where a SET
   * does not outlast the statement, so setting it once on the connection would do nothing. Not for
   * the migrations, whose DDL must open its batch.
   */
  lockTimeoutMs?: number;
  /**
   * How long a caller waits for a free connection of the pool (ms) before `PoolBusyError`: the API
   * fails fast (503 BUSY, try again), the worker waits longer. Default 30 s.
   */
  acquireTimeoutMs?: number;
  /** The program name the sessions carry (`program_name` in `sys.dm_exec_sessions`). */
  appName?: string;
  /**
   * Stands for the pool in the nesting check (`tx-scope.ts`): a connection asked of the pool
   * while one of its transactions is open in the same context is reported. Without it, no check.
   */
  scope?: object;
}

/** The program name of sessions that say nothing else. */
export const DEFAULT_APP_NAME = 'wansurvey';

/**
 * No connection of the pool came free in time (`MssqlOptions.acquireTimeoutMs`): the database is
 * slow, or every connection is busy. Answered as 503 BUSY with Retry-After (`ReportingFilter`).
 */
export class PoolBusyError extends Error {
  readonly code = 'BUSY';
  constructor(cause: unknown) {
    // Tarn names the last failure to open a connection, when there was one (a refused login).
    const why = cause instanceof Error ? cause.message : '';
    super(
      /unknown reason/.test(why) || !why
        ? 'No database connection came free in time'
        : `No database connection came free in time: ${why}`,
      { cause },
    );
    this.name = 'PoolBusyError';
  }
}

/** Whether an error is (or wraps) a wait for a pool's connection that timed out. */
export function isPoolBusy(e: unknown): boolean {
  for (let x = e as { cause?: unknown } | undefined, i = 0; x && i < 4; i++) {
    if (x instanceof PoolBusyError || x instanceof Tarn.TimeoutError) return true;
    x = x.cause as typeof x;
  }
  return false;
}

/**
 * `mssql://user:password@host:1433/database?encrypt=true&trustServerCertificate=false`:
 * encrypted by default, and the certificate checked unless told otherwise (a local container
 * has a self-signed one).
 */
export function parseMssqlUrl(url: string): Tedious.ConnectionConfiguration {
  const u = new URL(url);
  if (u.protocol !== 'mssql:') throw new Error('An mssql:// URL is required');
  const flag = (name: string, fallback: boolean) => {
    const v = u.searchParams.get(name);
    return v === null ? fallback : v === 'true';
  };
  return {
    server: u.hostname,
    authentication: {
      type: 'default',
      options: {
        userName: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
      },
    },
    options: {
      port: u.port ? Number(u.port) : 1433,
      database: decodeURIComponent(u.pathname.replace(/^\//, '')) || undefined,
      encrypt: flag('encrypt', true),
      trustServerCertificate: flag('trustServerCertificate', false),
    },
  };
}

/** How often a failure to open a connection is written, at most (the pool retries every second). */
const CREATE_FAIL_LOG_MS = 30_000;

/**
 * Tarn's pool, saying why it cannot open a connection: otherwise a database that refuses logins
 * (a failover, a wrong password) shows only as callers that time out. Written at most once every
 * 30 s, with how many more failures there were meanwhile.
 */
class LoggingPool<T> extends Tarn.Pool<T> {
  constructor(opts: ConstructorParameters<typeof Tarn.Pool<T>>[0]) {
    super(opts);
    let last = 0;
    let quiet = 0;
    this.on('createFail', (_id, err) => {
      const now = Date.now();
      if (now - last < CREATE_FAIL_LOG_MS) {
        quiet++;
        return;
      }
      const more = quiet ? ` (and ${quiet} more since the last report)` : '';
      last = now;
      quiet = 0;
      log().error(
        { context: 'Database', err },
        `Cannot open a database connection: ${err.message}${more}`,
      );
    });
  }
}

/**
 * The dialect of the pools: a wait for a connection that times out is a `PoolBusyError`; with
 * `scope`, a connection asked for inside an open transaction of the same pool is reported
 * (`checkNotNested`); with `lockTimeoutMs`, every statement carries the lock time limit (see
 * `MssqlOptions.lockTimeoutMs`).
 */
class PoolDialect extends MssqlDialect {
  constructor(
    config: ConstructorParameters<typeof MssqlDialect>[0],
    private readonly opts: MssqlOptions,
  ) {
    super(config);
  }

  override createDriver(): Driver {
    const driver = super.createDriver();
    const { lockTimeoutMs, scope } = this.opts;
    const prefix =
      lockTimeoutMs !== undefined && lockTimeoutMs >= 0
        ? `SET LOCK_TIMEOUT ${Math.trunc(lockTimeoutMs)}; `
        : null;
    const acquire = driver.acquireConnection.bind(driver);
    const patched = new WeakSet<DatabaseConnection>();
    // The pooled connection itself is changed, not wrapped: the pool gets back the very object it
    // handed out (a wrapper would never be released, and the pool would run dry).
    driver.acquireConnection = async () => {
      if (scope) checkNotNested(scope);
      let connection: DatabaseConnection;
      try {
        connection = await acquire();
      } catch (e) {
        throw isPoolBusy(e) ? new PoolBusyError(e) : e;
      }
      if (prefix && !patched.has(connection)) {
        patched.add(connection);
        const execute = connection.executeQuery.bind(connection);
        connection.executeQuery = (q) => execute({ ...q, sql: prefix + q.sql });
      }
      return connection;
    };
    return driver;
  }
}

/** A Kysely instance on SQL Server (tedious), pooled with tarn. */
export function createMssqlDb<DB>(url: string, opts: MssqlOptions = {}): Kysely<DB> {
  const base = parseMssqlUrl(url);
  return new Kysely<DB>({
    // LOG_LEVEL=debug: each statement and its duration, never its values (they are parameters;
    // the text holds only placeholders), cut short and on one line.
    log: (event) => {
      const l = log();
      if (!l.isLevelEnabled('debug')) return;
      const text = event.query.sql.replace(/\s+/g, ' ').trim();
      const ms = Math.round(event.queryDurationMillis);
      const sqlText = text.length > 300 ? `${text.slice(0, 300)}…` : text;
      if (event.level === 'error')
        l.debug({ context: 'SQL', ms, sql: sqlText, failed: true }, `SQL failed after ${ms} ms`);
      else l.debug({ context: 'SQL', ms, sql: sqlText }, `SQL ${ms} ms`);
    },
    dialect: new PoolDialect(
      {
        tarn: {
          ...Tarn,
          Pool: LoggingPool,
          options: {
            min: 0,
            max: opts.max ?? 10,
            acquireTimeoutMillis: opts.acquireTimeoutMs ?? 30_000,
            // A login that hangs is given up after this, and a failed one is tried again after a
            // second, not every 200 ms (a storm of logins against a database failing over).
            createTimeoutMillis: 15_000,
            createRetryIntervalMillis: 1_000,
            // An idle connection is kept 5 minutes (each new one is a TLS login), well within the
            // half hour after which Azure SQL's gateway drops an idle one.
            idleTimeoutMillis: 300_000,
          },
        },
        tedious: {
          ...Tedious,
          connectionFactory: () =>
            new Tedious.Connection({
              ...base,
              options: {
                ...base.options,
                appName: opts.appName ?? DEFAULT_APP_NAME,
                requestTimeout: opts.requestTimeoutMs ?? 30_000,
                connectTimeout: opts.connectTimeoutMs ?? 10_000,
              },
            }),
        },
      },
      opts,
    ),
  });
}

/** The SQL Server error number of a (possibly wrapped) driver error. */
export function mssqlNumber(e: unknown): number | undefined {
  for (let x = e as { number?: unknown; cause?: unknown } | undefined, i = 0; x && i < 4; i++) {
    if (typeof x.number === 'number') return x.number;
    x = x.cause as typeof x;
  }
  return undefined;
}
