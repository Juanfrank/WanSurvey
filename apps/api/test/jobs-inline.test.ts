import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { Engine } from '../src/db/engine.js';
import { JobsService, nextCronRun } from '../src/jobs/jobs.service.js';

/**
 * Jobs in one process, without Redis (App Service from a zip): within their kind's
 * concurrency, and tried again on failure, as BullMQ's workers would.
 */
describe('jobs without Redis', () => {
  const make = () => {
    const { REDIS_URL: _redis, ...env } = process.env;
    return new JobsService(loadConfig({ ...env, JOB_CONCURRENCY: '2' }), 'api');
  };
  const tick = () => new Promise((r) => setTimeout(r, 5));

  it('runs heavy jobs one at a time and light ones up to JOB_CONCURRENCY', async () => {
    const jobs = make();
    let heavy = 0;
    let light = 0;
    let mostHeavy = 0;
    let mostLight = 0;
    jobs.register('exports.build', async () => {
      mostHeavy = Math.max(mostHeavy, ++heavy);
      await tick();
      heavy--;
    });
    jobs.register('stats.touched', async () => {
      mostLight = Math.max(mostLight, ++light);
      await tick();
      light--;
    });
    for (let k = 0; k < 4; k++) {
      await jobs.enqueue('exports.build', { k });
      await jobs.enqueue('stats.touched', { k });
    }
    await jobs.drain();
    expect(mostHeavy).toBe(1);
    expect(mostLight).toBe(2);
  });

  it('tries a failing job three times, then gives up without stopping the others', async () => {
    const jobs = make();
    let tries = 0;
    let other = 0;
    jobs.register('stats.touched', async () => {
      tries++;
      throw new Error('database away');
    });
    jobs.register('bi.refresh', async () => {
      other++;
    });
    await jobs.enqueue('stats.touched', {});
    await jobs.enqueue('bi.refresh', {});
    await jobs.drain();
    expect(tries).toBe(3);
    expect(other).toBe(1);
  });

  it('succeeds on a later try', async () => {
    const jobs = make();
    let tries = 0;
    jobs.register('stats.touched', async () => {
      if (++tries < 2) throw new Error('once');
    });
    await jobs.enqueue('stats.touched', {});
    await jobs.drain();
    expect(tries).toBe(2);
  });
});

/**
 * Without Redis the schedules run on timers in the API (outside tests): cron patterns too, each
 * run under the job's application lock in the database.
 */
describe('schedules without Redis', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** An engine whose application lock is free, or held by another process (`held`). */
  const engine = (held = new Set<string>()) => {
    const locks: string[] = [];
    const fake = {
      withAppLock: async <T>(resource: string, fn: () => Promise<T>) => {
        locks.push(resource);
        if (held.has(resource)) return { ran: false as const };
        return { ran: true as const, value: await fn() };
      },
    };
    return { engine: fake as unknown as Engine, locks };
  };
  const make = (e?: Engine) => {
    const { REDIS_URL: _redis, ...env } = process.env;
    return new JobsService(loadConfig({ ...env, NODE_ENV: 'development' }), 'api', e);
  };

  it('computes the next run of a cron pattern in UTC', () => {
    const at = (iso: string) => new Date(iso);
    expect(nextCronRun('0 2 * * *', at('2026-03-01T01:59:00Z'))).toEqual(
      at('2026-03-01T02:00:00Z'),
    );
    // Strictly after: a run at 02:00 waits until the next day.
    expect(nextCronRun('0 2 * * *', at('2026-03-01T02:00:00Z'))).toEqual(
      at('2026-03-02T02:00:00Z'),
    );
    expect(nextCronRun('*/5 * * * *', at('2026-03-01T10:07:30Z'))).toEqual(
      at('2026-03-01T10:10:00Z'),
    );
    expect(nextCronRun('5 * * * *', at('2026-12-31T23:30:00Z'))).toEqual(
      at('2027-01-01T00:05:00Z'),
    );
  });

  it('runs a cron job at its time, under its lock, and again at the next one', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-01T01:59:00Z'));
    const { engine: e, locks } = engine();
    const jobs = make(e);
    const runs: string[] = [];
    jobs.register('stats.nightly', async () => {
      runs.push(new Date().toISOString());
    });
    jobs.schedule('stats.nightly', { cron: '0 2 * * *' });
    await jobs.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runs).toEqual(['2026-03-01T02:00:00.000Z']);
    expect(locks).toEqual(['wansurvey-job:stats.nightly']);
    await vi.advanceTimersByTimeAsync(24 * 3600_000);
    expect(runs).toEqual(['2026-03-01T02:00:00.000Z', '2026-03-02T02:00:00.000Z']);
    await jobs.onModuleDestroy();
  });

  it('waits longer than a timer takes for a far cron run', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-01T00:00:00Z'));
    const jobs = make(engine().engine);
    let runs = 0;
    jobs.register('yearly', async () => {
      runs++;
    });
    // Once a year: more than 2^31 ms (about 24.8 days) away.
    jobs.schedule('yearly', { cron: '0 0 1 1 *' });
    await jobs.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(30 * 24 * 3600_000);
    expect(runs).toBe(0);
    vi.setSystemTime(new Date('2026-12-31T23:59:00Z'));
    await vi.advanceTimersByTimeAsync(2 ** 31);
    expect(runs).toBe(1);
    await jobs.onModuleDestroy();
  });

  it('skips a run while another process holds the lock', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-01T00:00:00Z'));
    const { engine: e, locks } = engine(new Set(['wansurvey-job:webhooks.deliver']));
    const jobs = make(e);
    let runs = 0;
    jobs.register('webhooks.deliver', async () => {
      runs++;
    });
    jobs.schedule('webhooks.deliver', { everyMs: 15_000 });
    await jobs.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(locks).toHaveLength(2);
    expect(runs).toBe(0);
    await jobs.onModuleDestroy();
  });

  it('runs the start jobs once in this process', async () => {
    vi.useFakeTimers();
    const { engine: e, locks } = engine();
    const jobs = make(e);
    let runs = 0;
    jobs.register('cases.expiry', async () => {
      runs++;
    });
    await jobs.atStart('cases.expiry', 5000);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(runs).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toBe(1);
    expect(locks).toEqual(['wansurvey-job:cases.expiry']);
    await jobs.onModuleDestroy();
  });

  it('arms nothing in tests', async () => {
    vi.useFakeTimers();
    const { REDIS_URL: _redis, ...env } = process.env;
    const jobs = new JobsService(loadConfig({ ...env, NODE_ENV: 'test' }), 'api');
    let runs = 0;
    jobs.register('cases.expiry', async () => {
      runs++;
    });
    jobs.schedule('cases.expiry', { cron: '* * * * *' });
    await jobs.onApplicationBootstrap();
    await jobs.atStart('cases.expiry', 0);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(runs).toBe(0);
  });
});
