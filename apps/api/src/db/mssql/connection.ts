import { Kysely, MssqlDialect, type DatabaseConnection, type Driver } from 'kysely';
import * as Tarn from 'tarn';
import * as Tedious from 'tedious';
import { log } from '../../common/log.js';
import { ManagedIdentity } from '../../common/managed-identity.js';
import { telemetry } from '../../observability/app-insights.js';
import { checkNotNested } from './tx-scope.js';

/**
 * How long a new connection's login may take (ms). 30 s, as Microsoft advises for Azure SQL: a
 * login during a failover, a scale operation or a serverless database's resume can take that
 * long, and failing it sooner only turns a slow start into an error (and a retry).
 */
export const CONNECT_TIMEOUT_MS = 30_000;

export interface MssqlOptions {
  /** Connections in the pool. */
  max?: number;
  /** A statement running longer than this fails (ms); 0: no limit. */
  requestTimeoutMs?: number;
  /** How long a new connection's login may take (ms); `CONNECT_TIMEOUT_MS` by default. */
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
 * How a URL signs in (`authentication=`): with the user's SQL password (the default, `sql`), or
 * with Microsoft Entra and no password: `managed-identity` (the app on Azure, with its identity:
 * `clientId=` or AZURE_CLIENT_ID for a user-assigned one) or `azure-active-directory-default`
 * (whoever is signed in where it runs, `az login` included: how a DBA runs the migrations once
 * SQL logins are off).
 */
export const MSSQL_AUTHENTICATIONS = [
  'sql',
  'managed-identity',
  'azure-active-directory-default',
] as const;
export type MssqlAuthentication = (typeof MSSQL_AUTHENTICATIONS)[number];

/** The sign-in of an `mssql://` URL (`authentication=`, `sql` when absent). */
export function mssqlAuthentication(url: string): MssqlAuthentication {
  const v = new URL(url).searchParams.get('authentication') ?? 'sql';
  if (!(MSSQL_AUTHENTICATIONS as readonly string[]).includes(v))
    throw new Error(
      `authentication=${v} is not one of ${MSSQL_AUTHENTICATIONS.join(', ')} in the database URL`,
    );
  return v as MssqlAuthentication;
}

/**
 * `mssql://user:password@host:1433/database?encrypt=true&trustServerCertificate=false`:
 * encrypted by default, and the certificate checked unless told otherwise (a local container
 * has a self-signed one).
 *
 * With Microsoft Entra (`authentication=managed-identity`, see `MSSQL_AUTHENTICATIONS`) the URL
 * holds no password, and its user is only the name of the database user the identity maps to
 * (`mssql://wansurvey_app@server.database.windows.net/wansurvey?authentication=managed-identity`),
 * which the migrations grant to; the server knows the identity by its token.
 */
export function parseMssqlUrl(
  url: string,
  env: NodeJS.ProcessEnv = process.env,
): Tedious.ConnectionConfiguration {
  const u = new URL(url);
  if (u.protocol !== 'mssql:') throw new Error('An mssql:// URL is required');
  const flag = (name: string, fallback: boolean) => {
    const v = u.searchParams.get(name);
    return v === null ? fallback : v === 'true';
  };
  const how = mssqlAuthentication(url);
  if (how !== 'sql' && u.password)
    throw new Error(
      `A database URL with authentication=${how} signs in with Microsoft Entra: it holds no password`,
    );
  const clientId = u.searchParams.get('clientId') || env.AZURE_CLIENT_ID || undefined;
  const authentication: Tedious.ConnectionAuthentication =
    how === 'managed-identity'
      ? // The app's own identity client (as for Blob Storage and Key Vault): its tokens are kept
        // until shortly before they expire, and every new connection of the pool reuses them.
        { type: 'token-credential', options: { credential: new ManagedIdentity(clientId, env) } }
      : how === 'azure-active-directory-default'
        ? { type: 'azure-active-directory-default', options: { clientId } }
        : {
            type: 'default',
            options: {
              userName: decodeURIComponent(u.username),
              password: decodeURIComponent(u.password),
            },
          };
  return {
    server: u.hostname,
    authentication,
    options: {
      port: u.port ? Number(u.port) : 1433,
      database: decodeURIComponent(u.pathname.replace(/^\//, '')) || undefined,
      encrypt: flag('encrypt', true),
      trustServerCertificate: flag('trustServerCertificate', false),
    },
  };
}

/**
 * Pooled connections that must never serve again: their session may carry state the next user
 * must not see (SESSION_CONTEXT the end of a transaction failed to clear), or a transaction whose
 * end failed. The pool closes one when it comes back, and its check before handing a connection
 * out refuses it, so tarn throws it away and opens a new one (`LoggingPool`).
 */
const discarded = new WeakSet<object>();

/**
 * Marks the connection of the transaction `tx` to be closed instead of going back to the pool
 * (see `discarded`). Only for a transaction that is still open (before its commit or rollback).
 */
export async function discardConnection(tx: Pick<Kysely<unknown>, 'getExecutor'>): Promise<void> {
  // The transaction's executor hands out its one connection (no new one is asked of the pool).
  await tx.getExecutor().provideConnection(async (c) => {
    discarded.add(c);
  });
}

/** Whether the connection was discarded (`discardConnection`); for the tests. */
export function isDiscarded(connection: object): boolean {
  return discarded.has(connection);
}

/**
 * A connection handed back this recently (ms), by work none of whose statements failed, and whose
 * driver connection is still open and has reported no error (`broken`), is handed out again
 * without Kysely's check before it (`select 1`: one more round trip for every transaction). One
 * that sat idle longer, whose last use failed (`faulted`), or whose driver connection is not known
 * (`driverOf`) is checked.
 */
const FRESH_MS = 10_000;

/** The driver's connection under each pooled one (see `LoggingPool`'s `create`). */
const driverOf = new WeakMap<object, Tedious.Connection>();

/** Driver connections that reported an error or ended (`loggingErrors`). */
const broken = new WeakSet<Tedious.Connection>();

/** The driver connection made last (`loggingErrors`), taken by `LoggingPool`'s `create`. */
let made: Tedious.Connection | undefined;

/** When each pooled connection came back (`LoggingPool.release`), if its last use raised no error. */
const returnedAt = new WeakMap<object, number>();

/** Connections a statement or a BEGIN failed on since they were handed out (see `FRESH_MS`). */
const faulted = new WeakSet<object>();

/** Whether a pooled connection may be handed out again without Kysely's check (`FRESH_MS`). */
export function isFresh(connection: object, now = Date.now()): boolean {
  const at = returnedAt.get(connection);
  const driver = driverOf.get(connection);
  return (
    at !== undefined &&
    now - at < FRESH_MS &&
    driver !== undefined &&
    !broken.has(driver) &&
    !(driver as { closed?: boolean }).closed
  );
}

/** ROLLBACK without a transaction: SQL Server had already ended it. */
const NO_TRANSACTION = 3903;

/** How often a failure to open a connection is written, at most (the pool retries every second). */
const CREATE_FAIL_LOG_MS = 30_000;

/**
 * Tarn's pool, saying why it cannot open a connection: otherwise a database that refuses logins
 * (a failover, a wrong password) shows only as callers that time out. Written at most once every
 * 30 s, with how many more failures there were meanwhile.
 */
class LoggingPool<T> extends Tarn.Pool<T> {
  private readonly close: (resource: T) => unknown;

  constructor(opts: ConstructorParameters<typeof Tarn.Pool<T>>[0]) {
    // A discarded connection fails the check before it is handed out: tarn destroys it and
    // opens another. Kysely's own check (`select 1`, and whether the socket broke) runs otherwise,
    // unless the connection came back moments ago from work that went well (`FRESH_MS`).
    const validate = opts.validate;
    const create = opts.create;
    super({
      ...opts,
      // Kysely's `create` asks for the driver connection (`loggingErrors`) before its first await:
      // the one made then is the one under this pooled connection. If that ever changes, none is
      // known and every connection is checked as before.
      create: (...args: Parameters<typeof create>) => {
        made = undefined;
        // Tarn types `create` as returning `any`; Kysely's returns the connection, in a promise.
        const pending = create(...args) as T | Promise<T>;
        const driver = made as Tedious.Connection | undefined;
        made = undefined;
        return Promise.resolve(pending).then((r) => {
          if (driver) driverOf.set(r as object, driver);
          // Just signed in: handed out without a check.
          returnedAt.set(r as object, Date.now());
          return r;
        });
      },
      validate: (r: T) => {
        if (discarded.has(r as object)) return false;
        if (!validate || isFresh(r as object)) return true;
        return validate(r);
      },
    });
    this.close = opts.destroy;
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

  /**
   * A discarded connection is closed as it comes back (its session ends on the server at once);
   * it still goes back to tarn, whose check refuses it before anyone gets it (see `validate`).
   */
  override release(resource: T): boolean {
    const r = resource as object;
    if (faulted.has(r)) returnedAt.delete(r);
    else returnedAt.set(r, Date.now());
    faulted.delete(r);
    if (discarded.has(r)) {
      Promise.resolve()
        .then(() => this.close(resource))
        .catch((err: unknown) =>
          log().warn({ context: 'Database', err }, 'Could not close a discarded connection'),
        );
    }
    return super.release(resource);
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
    // A connection whose commit or rollback failed may still hold the transaction (or its
    // SESSION_CONTEXT): it is not handed out again. Kysely answers a failed commit with a
    // rollback, whose own failure (nothing left to roll back, or the same lost connection) would
    // hide why the commit failed: that one is reported.
    const commitFailed = new WeakMap<DatabaseConnection, unknown>();
    const commit = driver.commitTransaction.bind(driver);
    const rollback = driver.rollbackTransaction.bind(driver);
    driver.commitTransaction = async (connection) => {
      try {
        await commit(connection);
      } catch (e) {
        discarded.add(connection);
        commitFailed.set(connection, e);
        throw e;
      }
    };
    driver.rollbackTransaction = async (connection) => {
      const after = commitFailed.get(connection);
      commitFailed.delete(connection);
      try {
        await rollback(connection);
      } catch (e) {
        // 3903: SQL Server had already ended the transaction (a deadlock victim, an error raised
        // by a trigger); the connection is sound and serves again.
        if (after !== undefined || mssqlNumber(e) !== NO_TRANSACTION) discarded.add(connection);
        throw after ?? e;
      }
    };
    // The pooled connection itself is changed, not wrapped: the pool gets back the very object it
    // handed out (a wrapper would never be released, and the pool would run dry).
    const begin = driver.beginTransaction.bind(driver);
    driver.beginTransaction = async (connection, settings) => {
      try {
        await begin(connection, settings);
      } catch (e) {
        faulted.add(connection);
        throw e;
      }
    };
    driver.acquireConnection = async () => {
      if (scope) checkNotNested(scope);
      let connection: DatabaseConnection;
      try {
        connection = await acquire();
      } catch (e) {
        throw isPoolBusy(e) ? new PoolBusyError(e) : e;
      }
      if (!patched.has(connection)) {
        patched.add(connection);
        // A failed statement has the connection checked before its next use (`FRESH_MS`).
        const c = connection;
        const execute = c.executeQuery.bind(c);
        c.executeQuery = async (q) => {
          try {
            return await execute(prefix ? { ...q, sql: prefix + q.sql } : q);
          } catch (e) {
            faulted.add(c);
            throw e;
          }
        };
        const stream = c.streamQuery.bind(c);
        c.streamQuery = async function* (q, chunkSize) {
          try {
            yield* stream(prefix ? { ...q, sql: prefix + q.sql } : q, chunkSize);
          } catch (e) {
            faulted.add(c);
            throw e;
          }
        };
      }
      return connection;
    };
    return driver;
  }
}

/**
 * A driver connection whose errors (a broken socket) go to the log, with context, rather than to
 * stderr: Kysely's own listener writes them with `console.error`. The listeners still run (Kysely's
 * marks the connection broken for its check, and fails the login under way), with `console.error`
 * silenced while they do (they are synchronous). An error or the end of the connection also marks
 * it `broken`, so the pool checks it before handing it out again.
 */
export function loggingErrors(c: Tedious.Connection): Tedious.Connection {
  made = c;
  c.once('end', () => broken.add(c));
  const emit = c.emit.bind(c) as (event: string | symbol, ...args: unknown[]) => boolean;
  c.emit = (event: string | symbol, ...args: unknown[]) => {
    if (event !== 'error') return emit(event, ...args);
    broken.add(c);
    const err = args[0];
    log().warn(
      { context: 'Database', err },
      `Database connection error: ${err instanceof Error ? err.message : String(err)}`,
    );
    const print = console.error;
    console.error = () => undefined;
    try {
      return emit(event, ...args);
    } finally {
      console.error = print;
    }
  };
  return c;
}

/** A Kysely instance on SQL Server (tedious), pooled with tarn. */
export function createMssqlDb<DB>(url: string, opts: MssqlOptions = {}): Kysely<DB> {
  const base = parseMssqlUrl(url);
  const target = `${base.server} | ${base.options?.database ?? ''}`;
  return new Kysely<DB>({
    // LOG_LEVEL=debug: each statement and its duration, never its values (they are parameters;
    // the text holds only placeholders), cut short and on one line. The same, as a dependency of
    // the request under way, to Application Insights when that request is sampled.
    log: (event) => {
      const l = log();
      const debug = l.isLevelEnabled('debug');
      if (!debug && !telemetry.enabled) return;
      const text = event.query.sql.replace(/\s+/g, ' ').trim();
      const ms = Math.round(event.queryDurationMillis);
      const sqlText = text.length > 300 ? `${text.slice(0, 300)}…` : text;
      telemetry.trackDependency({
        type: 'SQL',
        target,
        // Its kind (SELECT, INSERT, EXEC…) names it; the text is in `data`.
        name: /^(\w+)/.exec(text)?.[1]?.toUpperCase() ?? 'SQL',
        data: sqlText,
        durationMs: event.queryDurationMillis,
        success: event.level !== 'error',
      });
      if (!debug) return;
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
            // A login that hangs is given up after this (once tedious's own connect timeout has
            // had its say), and a failed one is tried again after a second, not every 200 ms (a
            // storm of logins against a database failing over). A request that gives up waiting
            // (`acquireTimeoutMillis`) leaves the login running: the next request gets it.
            createTimeoutMillis: CONNECT_TIMEOUT_MS + 5_000,
            createRetryIntervalMillis: 1_000,
            // An idle connection is kept 5 minutes (each new one is a TLS login), well within the
            // half hour after which Azure SQL's gateway drops an idle one.
            idleTimeoutMillis: 300_000,
          },
        },
        tedious: {
          ...Tedious,
          connectionFactory: () =>
            loggingErrors(
              new Tedious.Connection({
                ...base,
                options: {
                  ...base.options,
                  appName: opts.appName ?? DEFAULT_APP_NAME,
                  requestTimeout: opts.requestTimeoutMs ?? 30_000,
                  connectTimeout: opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS,
                },
              }),
            ),
        },
      },
      opts,
    ),
  });
}

/**
 * SQL Server errors that say the database is briefly unavailable and the work may be tried again
 * (Azure SQL's list, plus 4221: a readable secondary not ready yet): cannot open the database
 * (4060), resource limits (10928, 10929), a failover or reconfiguration under way (40197, 40501,
 * 40613), and the server too busy to take the request (49918, 49919, 49920).
 */
const TRANSIENT_NUMBERS = new Set([
  4060, 4221, 10928, 10929, 40197, 40501, 40613, 49918, 49919, 49920,
]);
/**
 * Codes of the driver's own errors (tedious's `ConnectionError` and `RequestError`, never another
 * library's: an HTTP call that loses its socket inside a transaction is not a database failure)
 * when a connection is lost: the socket broke or was reset, or the connection closed (tedious
 * answers ECLOSE for the request it was running, and EINVALIDSTATE for any request sent
 * afterwards; ECONNCLOSED is the `mssql` package's name for it). A timeout counts only when the
 * connection itself timed out (a `ConnectionError`): a statement that ran past its time limit is
 * not tried again, as it would most likely run as long again.
 */
const TRANSIENT_CODES = new Set(['ESOCKET', 'ECONNRESET', 'ECONNCLOSED', 'ECLOSE']);

/**
 * Whether an error (possibly wrapped, or one of several the driver reports together) is
 * transient: the database or the connection failed for a moment, and the same work may succeed
 * if tried again on another connection.
 */
export function isTransient(e: unknown): boolean {
  const seen = new Set<unknown>();
  const visit = (x: unknown, depth: number): boolean => {
    if (!x || typeof x !== 'object' || depth > 4 || seen.has(x)) return false;
    seen.add(x);
    if (Array.isArray(x)) return x.some((y) => visit(y, depth + 1));
    const o = x as { number?: unknown; code?: unknown; message?: unknown };
    if (typeof o.number === 'number' && TRANSIENT_NUMBERS.has(o.number)) return true;
    const lost = x instanceof Tedious.ConnectionError;
    if ((lost || x instanceof Tedious.RequestError) && typeof o.code === 'string') {
      if (TRANSIENT_CODES.has(o.code)) return true;
      if (o.code === 'ETIMEOUT' && lost) return true;
      if (o.code === 'EINVALIDSTATE' && /Final state/.test(String(o.message))) return true;
    }
    const inner = x as { cause?: unknown; errors?: unknown };
    return visit(inner.cause, depth + 1) || visit(inner.errors, depth + 1);
  };
  return visit(e, 0);
}

/** The SQL Server error number of a (possibly wrapped) driver error. */
export function mssqlNumber(e: unknown): number | undefined {
  for (let x = e as { number?: unknown; cause?: unknown } | undefined, i = 0; x && i < 4; i++) {
    if (typeof x.number === 'number') return x.number;
    x = x.cause as typeof x;
  }
  return undefined;
}
