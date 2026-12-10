import { telemetry } from '../observability/app-insights.js';
import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap } from '@nestjs/common';
import { must } from '@wansurvey/schema';
import { Queue, Worker, type Job } from 'bullmq';
import { CronExpressionParser } from 'cron-parser';
import { Redis } from 'ioredis';
import { runsSchedules, webWorkerIndex } from '../cluster/worker.js';
import { within } from '../common/shutdown.js';
import { CONFIG, type AppConfig } from '../config.js';
import { Engine } from '../db/engine.js';
import { asJob } from '../db/job-context.js';
import { busy } from '../db/mssql/database.js';
import { outsideTransaction } from '../db/mssql/tx-scope.js';
import { PROCESS_ROLE, type ProcessRole } from './role.js';

/** Which part of the system this process is (M1). */
export { PROCESS_ROLE, type ProcessRole };

export type JobHandler = (data: Record<string, unknown>) => Promise<unknown>;

const QUEUE = 'wansurvey';
/**
 * Long, memory-hungry jobs (building exports) have a queue and workers of their own, so a big
 * export never delays e-mail sending or the live figures queued behind it.
 */
const HEAVY_QUEUE = 'wansurvey-heavy';
const HEAVY = new Set(['exports.build', 'papi.scan', 'bi.refresh', 'bi.tick']);
/** Failed jobs are kept a week (at most 500) to look into, then dropped. */
const KEEP_FAILED = { count: 500, age: 7 * 24 * 3600 };
/** Tries per job, as with BullMQ (`attempts`), and the first wait before trying again. */
const ATTEMPTS = 3;

/** At most `size` tasks at once, the rest wait their turn in order. */
class Lanes {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(private readonly size: number) {}
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.size) await new Promise<void>((go) => this.waiting.push(go));
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}
/**
 * Inline mode: the most jobs this process keeps queued or running at once. Beyond it a job is
 * refused (503 BUSY from `enqueue`, `false` from `offer`) rather than held in memory without end:
 * a request that queues work answers BUSY, and the sweeper or the next schedule picks up what
 * was left in the database.
 */
export const INLINE_QUEUE_MAX = 500;

/** Longest wait for Redis to take a job. */
const ENQUEUE_TIMEOUT_MS = 3000;

const withTimeout = <T>(ms: number, p: Promise<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Redis did not answer in ${ms} ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });

interface Schedule {
  name: string;
  everyMs?: number;
  cron?: string;
}

/** The longest delay `setTimeout` takes (about 24.8 days); longer waits are chained. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** The first time a cron pattern (UTC) fires strictly after `from`. */
export function nextCronRun(pattern: string, from: Date): Date {
  return CronExpressionParser.parse(pattern, { tz: 'UTC', currentDate: from }).next().toDate();
}

/** The last time a cron pattern (UTC) fired before `from`. */
export function prevCronRun(pattern: string, from: Date): Date {
  return CronExpressionParser.parse(pattern, { tz: 'UTC', currentDate: from }).prev().toDate();
}

/** How old a missed run of a cron schedule may be and still be run at start (inline mode). */
export const CATCH_UP_MS = 24 * 3600_000;

/**
 * The time of the run a cron schedule missed while no process ran it (a restart, a deploy), when
 * it should run now: the pattern's last time before `now` came after the job's last recorded
 * run, and within CATCH_UP_MS. Null: nothing missed, or never recorded (a first start runs
 * nothing early), or too long ago (the next time comes first anyway).
 */
export function missedRun(pattern: string, lastRun: Date | null, now: Date): Date | null {
  if (!lastRun) return null;
  const prev = prevCronRun(pattern, now);
  if (prev.getTime() <= lastRun.getTime()) return null;
  return now.getTime() - prev.getTime() <= CATCH_UP_MS ? prev : null;
}

/** A scheduled run in inline mode: of a cron schedule (its run is recorded), or a missed one. */
interface ScheduledRun {
  cron: boolean;
  /** A missed run being made up: skipped if a run at or after this time is already recorded. */
  missed?: Date;
}

/** The application lock (`sp_getapplock`) a scheduled run of a job takes in inline mode. */
export const jobLockName = (name: string) => `wansurvey-job:${name}`;

/**
 * Background jobs (M1). With `REDIS_URL` the API only enqueues to BullMQ and the worker process
 * runs the jobs and the schedules. Without Redis (App Service from a zip, development, API tests)
 * jobs run in this process after a short delay, and the schedules (every N ms, and cron patterns
 * in UTC) run on timers outside tests. In that mode each scheduled run takes the SQL Server
 * application lock `wansurvey-job:<name>` without waiting, so a second instance or a staging slot
 * on the same database skips the run instead of doing it twice. Inline jobs use a database pool
 * of their own with the worker's statement time limit (`Engine`), and at most INLINE_QUEUE_MAX of
 * them are kept queued or running.
 *
 * A job id makes enqueueing idempotent while the job waits: several submissions on the same
 * day refresh that day's figures once (`delayMs` is the debounce window).
 */
@Injectable()
export class JobsService implements OnApplicationBootstrap {
  private readonly logger = new Logger('Jobs');
  private readonly handlers = new Map<string, JobHandler>();
  private readonly schedules: Schedule[] = [];
  private queue: Queue | null = null;
  private heavyQueue: Queue | null = null;
  private readonly workers: Worker[] = [];
  /** The worker's connections to Redis, one per BullMQ worker (none in the API). */
  private readonly connections: Redis[] = [];
  private producer: Redis | null = null;
  private readonly intervals = new Set<ReturnType<typeof setInterval>>();
  /** Inline mode: timers of the cron schedules and of the start runs, and whether they stop. */
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private stopped = false;
  /** Shut down: the jobs have stopped and the queues are closing; nothing more is queued. */
  private shut = false;
  private armed = false;
  /** Inline mode: scheduled jobs running in this process (a run never overlaps the last one). */
  private readonly ticking = new Set<string>();
  /** Inline mode: jobs waiting for their delay (by key) and jobs running. */
  private readonly waiting = new Map<string, () => void>();
  private readonly running = new Set<Promise<unknown>>();
  private seq = 0;
  /** Inline mode: what BullMQ's workers bound with Redis, light and heavy jobs apart. */
  private readonly light: Lanes;
  private readonly heavy: Lanes;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(PROCESS_ROLE) private readonly role: ProcessRole,
    @Optional() private readonly engine?: Engine,
  ) {
    this.light = new Lanes(config.JOB_CONCURRENCY);
    this.heavy = new Lanes(config.HEAVY_JOB_CONCURRENCY);
    if (config.REDIS_URL) {
      // Producers fail fast, so a request never hangs on an unreachable Redis (BullMQ's advice
      // for queues); the workers' connections (`onApplicationBootstrap`) wait for it instead.
      this.producer = new Redis(config.REDIS_URL, {
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        connectTimeout: 5000,
      });
      this.producer.on('error', (e: Error) => this.logger.warn(`Redis: ${e.message}`));
      this.queue = new Queue(QUEUE, { connection: this.producer });
      this.heavyQueue = new Queue(HEAVY_QUEUE, { connection: this.producer });
      // BullMQ's own errors (a script that failed, a lost connection) go to the log, not stderr.
      for (const q of [this.queue, this.heavyQueue])
        q.on('error', (e: Error) => this.logger.warn(`Queue ${q.name}: ${e.message}`));
    }
  }

  /**
   * Enqueues without ever failing the caller: when Redis is unavailable the job is logged as
   * not queued, and the work is picked up later (the sweeper, the next schedule or the
   * nightly recompute).
   */
  async offer(
    name: string,
    data: Record<string, unknown> = {},
    opts: { jobId?: string; delayMs?: number } = {},
  ): Promise<boolean> {
    try {
      await this.enqueue(name, data, opts);
      return true;
    } catch (e) {
      this.logger.warn(`Job ${name} not queued: ${(e as Error).message}`);
      return false;
    }
  }

  get inline(): boolean {
    return !this.queue;
  }

  /** Inline mode: jobs queued (waiting for their delay or their turn) or running here. */
  get backlog(): number {
    return this.waiting.size + this.running.size;
  }

  /**
   * Inline mode: 503 BUSY (with Retry-After) when no more jobs may be queued here
   * (`INLINE_QUEUE_MAX`). A request that is about to queue work calls it before writing anything,
   * so it is refused whole rather than half done. With Redis there is no such limit.
   */
  assertRoom(): void {
    if (this.inline && this.backlog >= INLINE_QUEUE_MAX) throw busy();
  }

  register(name: string, handler: JobHandler): void {
    this.handlers.set(name, handler);
  }

  /** A job repeated every `everyMs`, or on a cron pattern (UTC). */
  schedule(name: string, when: { everyMs: number } | { cron: string }): void {
    this.schedules.push({ name, ...when });
  }

  /**
   * A job to run once when the background work starts, after `delayMs`: on the worker with
   * Redis, or in this process without Redis (under the job's application lock, as a scheduled
   * run; of the HTTP workers of one instance only in worker 1). Never in tests.
   */
  async atStart(name: string, delayMs: number): Promise<void> {
    if (!this.inline) {
      if (this.role === 'worker') await this.offer(name, {}, { delayMs });
      return;
    }
    if (this.config.NODE_ENV === 'test' || !runsSchedules()) return;
    this.later(delayMs, () => this.tick(name));
  }

  async enqueue(
    name: string,
    data: Record<string, unknown> = {},
    opts: { jobId?: string; delayMs?: number } = {},
  ): Promise<void> {
    if (this.shut) {
      // A request or job that outlived the shutdown's waits: the database and Redis are closing.
      // What it was for is rebuilt from the database (the sweeper, the nightly recompute).
      this.logger.warn(`Job ${name} not queued: the process is shutting down`);
      return;
    }
    if (this.queue) {
      const queue = HEAVY.has(name)
        ? must(this.heavyQueue, 'the heavy queue (made with the other)')
        : this.queue;
      await withTimeout(
        ENQUEUE_TIMEOUT_MS,
        queue.add(name, data, {
          // BullMQ job ids may not contain ':' (it separates Redis keys).
          ...(opts.jobId ? { jobId: `${name}.${opts.jobId}`.replaceAll(':', '_') } : {}),
          delay: opts.delayMs ?? 0,
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: true,
          removeOnFail: KEEP_FAILED,
        }),
      );
      return;
    }
    const key = opts.jobId ? `${name}.${opts.jobId}` : `${name}.${++this.seq}`;
    if (this.waiting.has(key)) return;
    this.assertRoom();
    const fire = () => {
      clearTimeout(timer);
      this.waiting.delete(key);
      // A job is work of its own, even when a transaction that is still open queued it.
      const run = outsideTransaction(() => this.runInline(name, data)).finally(() =>
        this.running.delete(run),
      );
      this.running.add(run);
    };
    const timer = setTimeout(fire, opts.delayMs ?? 0);
    this.waiting.set(key, fire);
  }

  /**
   * A job of an organisation this process does not open (single-tenant mode: a closed one) is
   * set aside: it ends without running and without failing (BullMQ then drops it). What it was
   * for stays in the database, and every job with an organisation is rebuilt from there once the
   * organisation is open: an export or a scan batch still queued is offered again by the sweeper
   * (`jobs.sweep`), and the figures by the nightly recompute (`stats.nightly`).
   */
  private async closed(name: string, data: Record<string, unknown>): Promise<boolean> {
    const t = data.tenantId;
    if (!this.engine || typeof t !== 'string' || (await this.engine.opens(t))) return false;
    this.logger.debug(`Job ${name} set aside: its organisation is closed in this installation`);
    return true;
  }

  /**
   * Runs a job now in this process (inline mode, tests, and the worker), as job work: without
   * Redis on the jobs' own pool (`Engine`).
   */
  async run(name: string, data: Record<string, unknown>): Promise<unknown> {
    const handler = this.handlers.get(name);
    if (!handler) throw new Error(`No handler for job ${name}`);
    try {
      return await asJob(async () => {
        if (await this.closed(name, data)) return undefined;
        return handler(data);
      });
    } catch (e) {
      this.logger.error(`Job ${name} failed: ${(e as Error).message}`);
      telemetry.trackException(e, { job: name });
      if (this.queue) throw e;
      return undefined;
    }
  }

  /**
   * Inline mode (one process, no Redis): as BullMQ would run it, within the concurrency of
   * its kind (one heavy job at a time) and tried up to ATTEMPTS times, waiting longer each
   * time. A job lost to a restart is picked up by the sweeper or the nightly recompute.
   * `locked` (a scheduled run): each try takes the job's application lock once it has its turn,
   * so the connection holding the lock counts within the same concurrency. Every try runs as job
   * work, on the jobs' own pool (`Engine`), the lock included.
   */
  private async runInline(
    name: string,
    data: Record<string, unknown>,
    scheduled?: ScheduledRun,
  ): Promise<unknown> {
    const lanes = HEAVY.has(name) ? this.heavy : this.light;
    for (let attempt = 1; ; attempt++) {
      try {
        return await lanes.run(() =>
          asJob(() =>
            scheduled ? this.attemptLocked(name, data, scheduled) : this.attempt(name, data),
          ),
        );
      } catch (e) {
        if (attempt >= ATTEMPTS) {
          this.logger.error(`Job ${name} failed for good: ${(e as Error).message}`);
          telemetry.trackException(e, { job: name, failedForGood: 'true' });
          return undefined;
        }
        this.logger.warn(`Job ${name} will be tried again: ${(e as Error).message}`);
        await new Promise((r) => setTimeout(r, this.config.JOB_RETRY_MS * 2 ** (attempt - 1)));
      }
    }
  }

  private async attempt(name: string, data: Record<string, unknown>) {
    const handler = this.handlers.get(name);
    if (!handler) throw new Error(`No handler for job ${name}`);
    if (await this.closed(name, data)) return undefined;
    return handler(data);
  }

  /**
   * One try under the job's application lock; skipped while another process holds it. A cron
   * schedule's run is recorded once done (`job_schedule_runs`), under the lock, so a missed run
   * that another process has made up meanwhile is not made up again.
   */
  private async attemptLocked(
    name: string,
    data: Record<string, unknown>,
    scheduled: ScheduledRun,
  ): Promise<unknown> {
    const engine = this.engine;
    if (!engine) return this.attempt(name, data);
    const got = await engine.withAppLock(jobLockName(name), async () => {
      const began = new Date();
      if (scheduled.missed) {
        const last = await engine.scheduleLastRun(name);
        if (last && last.getTime() >= scheduled.missed.getTime()) {
          this.logger.debug(`Job ${name}: its missed run was made up by another process`);
          return undefined;
        }
      }
      const value = await this.attempt(name, data);
      // The work is done: a failed record only means a restart may make this run up again.
      if (scheduled.cron)
        await engine
          .recordScheduleRun(name, began)
          .catch((e: Error) =>
            this.logger.warn(`Job ${name}: its run was not recorded: ${e.message}`),
          );
      return value;
    });
    if (got.ran) return got.value;
    this.logger.debug(`Job ${name} skipped: another process is running it`);
    return undefined;
  }

  /** Inline mode: runs waiting jobs now and waits until every job has finished. */
  async drain(): Promise<void> {
    while (this.waiting.size || this.running.size) {
      for (const fire of [...this.waiting.values()]) fire();
      await Promise.all([...this.running]);
    }
  }

  async onApplicationBootstrap() {
    if (this.queue) {
      if (this.role !== 'worker') return;
      for (const s of this.schedules)
        await this.queue.upsertJobScheduler(
          s.name,
          s.everyMs
            ? { every: s.everyMs }
            : { pattern: must(s.cron, `the cron of ${s.name}`), tz: 'UTC' },
          { name: s.name, opts: { removeOnComplete: true, removeOnFail: KEEP_FAILED } },
        );
      // A schedule this start does not make (turned off by configuration, such as
      // BI_REFRESH_CRON=off or DISPATCH_INTERVAL_MS=0, or one a newer version dropped) would
      // otherwise stay in Redis and keep running: it is removed, with its next run (I13).
      const scheduled = new Set(this.schedules.map((s) => s.name));
      for (const old of await this.queue.getJobSchedulers(0, -1))
        if (!scheduled.has(old.key)) {
          await this.queue.removeJobScheduler(old.key);
          this.logger.log(`Schedule ${old.key} removed: not scheduled by this configuration`);
        }
      // Each worker takes at most `concurrency` jobs at a time from its queue (pulling, so
      // extra worker instances share the load); jobs keep within the database pool.
      for (const [queue, concurrency] of [
        [QUEUE, this.config.JOB_CONCURRENCY],
        [HEAVY_QUEUE, this.config.HEAVY_JOB_CONCURRENCY],
      ] as const) {
        // Workers block on Redis and wait for it to come back.
        const connection = new Redis(must(this.config.REDIS_URL, 'REDIS_URL (the queues use it)'), {
          maxRetriesPerRequest: null,
        });
        connection.on('error', (e: Error) => this.logger.warn(`Redis: ${e.message}`));
        this.connections.push(connection);
        const worker = new Worker(
          queue,
          (job: Job<Record<string, unknown>>) => this.run(job.name, job.data),
          {
            connection,
            concurrency,
          },
        );
        worker.on('error', (e: Error) => this.logger.warn(`Worker ${queue}: ${e.message}`));
        worker.on('failed', (job, err) =>
          this.logger.warn(`Job ${job?.name} attempt ${job?.attemptsMade} failed: ${err.message}`),
        );
        this.workers.push(worker);
        this.logger.log(`Worker listening on queue ${queue} (${concurrency} at a time)`);
      }
      return;
    }
    // Inline: schedules run on timers, except in tests (which call `run` directly), and of the
    // HTTP workers of one instance (WEB_CONCURRENCY) only in worker 1.
    if (this.config.NODE_ENV === 'test') return;
    if (!runsSchedules()) {
      this.logger.log('Schedules and start runs: in worker 1 of this instance, not here');
      return;
    }
    this.startSchedules();
    if (webWorkerIndex() !== null)
      this.logger.log(`Schedules and start runs of this instance: here (${this.schedules.length})`);
  }

  /** Inline mode: arms every schedule, once (also called by tests, which skip the bootstrap). */
  startSchedules(): void {
    if (this.armed) return;
    this.armed = true;
    for (const s of this.schedules) {
      if (s.cron) {
        try {
          this.armCron(s.name, s.cron, new Date());
          void this.catchUp(s.name, s.cron);
        } catch (e) {
          // A pattern that does not parse (BI_REFRESH_CRON) stops that schedule, not the start.
          this.logger.error(`Job ${s.name} not scheduled: cron ${s.cron}: ${(e as Error).message}`);
        }
        continue;
      }
      const t = setInterval(() => this.tick(s.name), s.everyMs);
      t.unref();
      this.intervals.add(t);
    }
  }

  /** Waits for the next time the pattern fires after `from`, runs the job and waits again. */
  private armCron(name: string, cron: string, from: Date): void {
    const at = nextCronRun(cron, from).getTime();
    const wait = () => {
      const left = at - Date.now();
      // A wait longer than a timer takes is done in steps.
      if (left > MAX_TIMER_MS) return this.later(MAX_TIMER_MS, wait);
      this.later(left, () => {
        // From `at` at least: a timer that fires a moment early does not run twice.
        this.armCron(name, cron, new Date(Math.max(Date.now(), at)));
        this.tick(name);
      });
    };
    wait();
  }

  /**
   * At start: runs once now a cron schedule's run missed while no process ran it (within
   * CATCH_UP_MS; see `missedRun`). A schedule never recorded is only recorded, from now.
   */
  private async catchUp(name: string, cron: string): Promise<void> {
    const engine = this.engine;
    if (!engine) return;
    try {
      const now = new Date();
      const last = await engine.scheduleLastRun(name);
      if (!last) return await engine.recordScheduleRun(name, now, true);
      const missed = missedRun(cron, last, now);
      if (!missed) return;
      this.logger.log(
        `Job ${name}: its run of ${missed.toISOString()} was missed (last run ${last.toISOString()}): running it now`,
      );
      this.tick(name, missed);
    } catch (e) {
      this.logger.warn(`Job ${name}: could not check for a missed run: ${(e as Error).message}`);
    }
  }

  /** An unref'd timer (it never keeps the process alive), forgotten once it fires. */
  private later(ms: number, fn: () => void): void {
    if (this.stopped) return;
    const t = setTimeout(
      () => {
        this.timers.delete(t);
        if (!this.stopped) fn();
      },
      Math.max(0, ms),
    );
    t.unref();
    this.timers.add(t);
  }

  /**
   * Inline mode: one scheduled run. Skipped while the last run of the same job is still going in
   * this process, or while another process on the database holds the job's application lock.
   */
  private tick(name: string, missed?: Date): void {
    if (this.stopped) return;
    if (this.ticking.has(name)) {
      this.logger.debug(`Job ${name} skipped: its last run has not finished`);
      return;
    }
    // A full queue (INLINE_QUEUE_MAX): this run waits for the next time instead.
    if (this.backlog >= INLINE_QUEUE_MAX) {
      this.logger.warn(`Job ${name} skipped: ${this.backlog} jobs are queued or running`);
      return;
    }
    this.ticking.add(name);
    // Within the concurrency of its kind and tried again on failure, as any inline job.
    const cron = this.schedules.some((s) => s.name === name && s.cron);
    const run = this.runInline(name, {}, { cron, missed }).finally(() => this.ticking.delete(name));
    this.running.add(run);
    void run.finally(() => this.running.delete(run));
  }

  /**
   * Shutdown (`ShutdownSequence`, once HTTP is closed): takes no new jobs, lets those running (and,
   * inline, those waiting for their delay) finish for up to `timeoutMs`, then closes the queues
   * and Redis. A job still running after that is left: BullMQ hands it to another worker once
   * its lock expires; an inline one is picked up again by the sweeper where it has state.
   */
  async close(timeoutMs = Infinity): Promise<void> {
    this.stopped = true;
    for (const t of this.intervals) clearInterval(t);
    for (const t of this.timers) clearTimeout(t);
    const inline = this.running.size + this.waiting.size;
    if (inline) this.logger.log(`Shutdown: waiting for ${inline} jobs (at most ${timeoutMs} ms)`);
    if (this.workers.length)
      this.logger.log(`Shutdown: taking no new jobs; those running get at most ${timeoutMs} ms`);
    const finished = Promise.all([this.drain(), ...this.workers.map((w) => w.close())]).catch(
      (e: Error) => this.logger.warn(`Shutdown: stopping the jobs failed: ${e.message}`),
    );
    let done = true;
    if (Number.isFinite(timeoutMs)) done = await within(finished, timeoutMs);
    else await finished;
    if (!done)
      this.logger.warn(`Shutdown: jobs still running after ${timeoutMs} ms are left unfinished`);
    else if (inline || this.workers.length) this.logger.log('Shutdown: jobs stopped');
    this.shut = true;
    await this.queue?.close();
    await this.heavyQueue?.close();
    for (const c of this.connections) c.disconnect();
    this.producer?.disconnect();
  }
}
