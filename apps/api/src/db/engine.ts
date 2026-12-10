import { Inject, Injectable, Optional } from '@nestjs/common';
import { PROCESS_ROLE, type ProcessRole } from '../jobs/role.js';
import { CONFIG, type AppConfig } from '../config.js';
import { inJob } from './job-context.js';
import { MssqlDatabase, type TenantFence } from './mssql/database.js';

/** How long a request waits for a free database connection before 503 BUSY (ms). */
export const API_ACQUIRE_TIMEOUT_MS = 8_000;
/** How long a job waits for one (ms). */
export const WORKER_ACQUIRE_TIMEOUT_MS = 60_000;

/**
 * The database of a process: SQL Server.
 *
 * Without Redis the jobs run in the API process (inline mode), and they get a small pool of their
 * own (`jobs`): 2 × (JOB_CONCURRENCY + HEAVY_JOB_CONCURRENCY) connections, the worker's statement
 * time limit, a 60 s wait for a connection, and sessions named `wansurvey-jobs`. Code running as a
 * job (`asJob`, entered by `JobsService`) gets that pool from `sql`; everything else the API's.
 * Two per lane: a scheduled run holds its application lock on one connection for the whole run
 * while it works on another, so with every lane running a schedule none waits for another's work.
 */
@Injectable()
export class Engine {
  private readonly api: MssqlDatabase;
  /** Inline mode only: the jobs' own pool (see above); null in the worker and with Redis. */
  readonly jobs: MssqlDatabase | null;

  constructor(
    @Inject(CONFIG) config: AppConfig,
    @Optional() @Inject(PROCESS_ROLE) role: ProcessRole = 'api',
  ) {
    // The worker has a pool of its own, and its statements may think for a while (an export).
    const worker = role === 'worker';
    this.jobs =
      !worker && !config.REDIS_URL
        ? new MssqlDatabase(config.DATABASE_URL, {
            max: 2 * (config.JOB_CONCURRENCY + config.HEAVY_JOB_CONCURRENCY),
            lockTimeoutMs: config.DB_LOCK_TIMEOUT_MS,
            requestTimeoutMs: config.DB_WORKER_STATEMENT_TIMEOUT_MS,
            acquireTimeoutMs: WORKER_ACQUIRE_TIMEOUT_MS,
            appName: 'wansurvey-jobs',
          })
        : null;
    this.api = new MssqlDatabase(config.DATABASE_URL, {
      max: worker ? config.DB_WORKER_POOL_MAX : config.DB_POOL_MAX,
      lockTimeoutMs: config.DB_LOCK_TIMEOUT_MS,
      requestTimeoutMs: worker
        ? config.DB_WORKER_STATEMENT_TIMEOUT_MS
        : config.DB_STATEMENT_TIMEOUT_MS,
      // A request that finds no free connection soon answers 503 BUSY (try again) rather than
      // queueing for long; a job can wait its turn.
      acquireTimeoutMs: worker ? WORKER_ACQUIRE_TIMEOUT_MS : API_ACQUIRE_TIMEOUT_MS,
      appName: worker ? 'wansurvey-worker' : 'wansurvey-api',
    });
  }

  /** The database of the running code: inside a job in inline mode the jobs' pool, else the API's. */
  get sql(): MssqlDatabase {
    return this.jobs && inJob() ? this.jobs : this.api;
  }

  /**
   * Every organisation with its slug and creation time, oldest first, whatever the fence (how
   * single-tenant mode chooses the one it serves).
   */
  everyTenant(): Promise<{ id: string; slug: string; createdAt: Date }[]> {
    return this.sql.everyTenant();
  }

  /** Closes the organisations `opens` refuses (single-tenant mode); see `MssqlDatabase.fence`. */
  fence(opens: TenantFence | null, ready?: () => Promise<unknown>): void {
    this.api.fence(opens, ready);
    this.jobs?.fence(opens, ready);
  }

  /** Whether the organisation may be opened by this process. */
  opens(tenantId: string): Promise<boolean> {
    return this.sql.opens(tenantId);
  }

  /** Every organisation that may be opened here (only the served one in single-tenant mode). */
  allTenantIds(): Promise<string[]> {
    return this.sql.allTenantIds();
  }

  /** Every organisation, closed ones included: only for the retention jobs. */
  allTenantIdsForRetention(): Promise<string[]> {
    return this.sql.allTenantIdsForRetention();
  }

  /** The organisation and id of a live share link, from the hash of its token. */
  shareLinkByHash(hash: string): Promise<{ id: string; tenantId: string } | null> {
    return this.sql.shareLinkByHash(hash);
  }

  /** The organisation of an invitation, from its id. */
  invitationTenant(id: string, opts: { evenClosed?: boolean } = {}): Promise<string | null> {
    return this.sql.invitationTenant(id, opts);
  }

  /** The organisations that invited an address (e-mail or number). */
  tenantsInvitedAt(address: string, opts: { evenClosed?: boolean } = {}): Promise<string[]> {
    return this.sql.tenantsInvitedAt(address, opts);
  }

  /** The organisations with invitations or reminders due. */
  tenantsWithMailDue(): Promise<string[]> {
    return this.sql.tenantsWithMailDue();
  }

  /**
   * Runs `fn` unless another process holds the application lock; see `MssqlDatabase`. Inside a
   * job (inline mode) the lock is held on a connection of the jobs' pool.
   */
  withAppLock<T>(
    resource: string,
    fn: () => Promise<T>,
  ): Promise<{ ran: true; value: T } | { ran: false }> {
    return this.sql.withAppLock(resource, fn);
  }

  /** When a scheduled job last ran in this installation; see `MssqlDatabase`. */
  scheduleLastRun(name: string): Promise<Date | null> {
    return this.sql.scheduleLastRun(name);
  }

  /** Records a scheduled job's run; see `MssqlDatabase`. */
  recordScheduleRun(name: string, at: Date, onlyIfNew = false): Promise<void> {
    return this.sql.recordScheduleRun(name, at, onlyIfNew);
  }

  /** Whether the database answers (on the health check's own connection). */
  probe(): Promise<boolean> {
    return this.api.probe();
  }

  /**
   * Closes the pools. Called by `ShutdownSequence` (app.module.ts) last, once HTTP is closed and
   * the jobs have stopped, not from a Nest hook: `onModuleDestroy` runs while HTTP still serves.
   */
  async close() {
    await Promise.all([this.api.destroy(), this.jobs?.destroy()]);
  }
}
