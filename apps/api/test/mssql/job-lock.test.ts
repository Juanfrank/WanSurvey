import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import type { Engine } from '../../src/db/engine.js';
import { MssqlDatabase } from '../../src/db/mssql/database.js';
import { JobsService, jobLockName, prevCronRun } from '../../src/jobs/jobs.service.js';
import { runMssqlMigrations } from '../../src/db/mssql/migrate.js';
import { ADMIN_URL, APP_URL, configured, unique } from './harness.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Without Redis every instance runs the schedules itself: the application lock of a job in the
 * database lets only one of them (a second instance, a staging slot) run it at a time.
 */
describe.skipIf(!configured)('SQL Server: the application lock of a scheduled job', () => {
  // Two pools, as two processes on the same database would have.
  const a = new MssqlDatabase(APP_URL ?? '', { max: 3 });
  const b = new MssqlDatabase(APP_URL ?? '', { max: 3 });
  // The database may be new: this file may run before any other has migrated it.
  beforeAll(() => runMssqlMigrations(ADMIN_URL!, APP_URL!));
  afterAll(async () => {
    await a.destroy();
    await b.destroy();
  });

  it('runs only one of two concurrent runs of the same job, then frees the lock', async () => {
    const name = jobLockName(unique('job'));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let runs = 0;
    const first = a.withAppLock(name, async () => {
      runs++;
      await gate;
      return 'a';
    });
    await sleep(200);
    const second = await b.withAppLock(name, async () => {
      runs++;
      return 'b';
    });
    expect(second).toEqual({ ran: false });
    release();
    expect(await first).toEqual({ ran: true, value: 'a' });
    expect(runs).toBe(1);
    // Released with the transaction: the other process may take it now.
    expect(await b.withAppLock(name, async () => 'b')).toEqual({ ran: true, value: 'b' });
  });

  it('frees the lock when the run fails', async () => {
    const name = jobLockName(unique('job'));
    await expect(
      a.withAppLock(name, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await b.withAppLock(name, async () => 1)).toEqual({ ran: true, value: 1 });
  });

  it('does not hold up a different job', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const first = a.withAppLock(jobLockName(unique('job')), () => gate);
    await sleep(100);
    expect(await b.withAppLock(jobLockName(unique('job')), async () => 2)).toEqual({
      ran: true,
      value: 2,
    });
    release();
    await first;
  });

  it('two instances on timers never run the same schedule at once', async () => {
    const { REDIS_URL: _redis, ...env } = process.env;
    const config = loadConfig({ ...env, NODE_ENV: 'development' });
    const job = unique('job');
    let now = 0;
    let most = 0;
    let runs = 0;
    const instances = [a, b].map((db) => {
      const engine = { withAppLock: db.withAppLock.bind(db) } as unknown as Engine;
      const jobs = new JobsService(config, 'api', engine);
      jobs.register(job, async () => {
        most = Math.max(most, ++now);
        runs++;
        await sleep(250);
        now--;
      });
      jobs.schedule(job, { everyMs: 40 });
      jobs.startSchedules();
      return jobs;
    });
    await sleep(1500);
    for (const jobs of instances) await jobs.close();
    expect(most).toBe(1);
    expect(runs).toBeGreaterThan(1);
  });

  /** One instance's jobs on its own pool, a job that counts its runs, on a daily schedule. */
  const instance = (db: MssqlDatabase, job: string, counter: { runs: number }) => {
    const { REDIS_URL: _redis, ...env } = process.env;
    const engine = {
      withAppLock: db.withAppLock.bind(db),
      scheduleLastRun: db.scheduleLastRun.bind(db),
      recordScheduleRun: db.recordScheduleRun.bind(db),
    } as unknown as Engine;
    const jobs = new JobsService(loadConfig({ ...env, NODE_ENV: 'development' }), 'api', engine);
    jobs.register(job, async () => {
      counter.runs++;
      await sleep(300);
    });
    jobs.schedule(job, { cron: '0 0 * * *' });
    return jobs;
  };

  it('two instances starting together make up a missed daily run once, and record it', async () => {
    const job = unique('job');
    const midnight = prevCronRun('0 0 * * *', new Date());
    // The last run recorded is the day before: today's midnight run was missed.
    await a.recordScheduleRun(job, new Date(midnight.getTime() - 24 * 3600_000));
    const counter = { runs: 0 };
    const instances = [a, b].map((db) => instance(db, job, counter));
    const began = Date.now();
    for (const jobs of instances) jobs.startSchedules();
    await sleep(1500);
    for (const jobs of instances) await jobs.close();
    expect(counter.runs).toBe(1);
    const last = await b.scheduleLastRun(job);
    expect(last?.getTime()).toBeGreaterThanOrEqual(began - 1000);
    // A third start finds nothing missed.
    const again = instance(a, job, counter);
    again.startSchedules();
    await sleep(800);
    await again.close();
    expect(counter.runs).toBe(1);
  });

  it('a first start only records the schedule', async () => {
    const job = unique('job');
    const counter = { runs: 0 };
    const jobs = instance(a, job, counter);
    const began = Date.now();
    jobs.startSchedules();
    await sleep(800);
    await jobs.close();
    expect(counter.runs).toBe(0);
    expect((await a.scheduleLastRun(job))?.getTime()).toBeGreaterThanOrEqual(began - 1000);
  });
});
