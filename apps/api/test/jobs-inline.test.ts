import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { Engine } from '../src/db/engine.js';
import { asJob, inJob } from '../src/db/job-context.js';
import { LocalBus } from '../src/jobs/bus.js';
import {
  INLINE_QUEUE_MAX,
  JobsService,
  missedRun,
  nextCronRun,
  prevCronRun,
} from '../src/jobs/jobs.service.js';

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

  it('runs every job as job work (the jobs’ own pool), and nothing else', async () => {
    const jobs = make();
    const seen: boolean[] = [];
    jobs.register('stats.touched', async () => {
      await tick();
      seen.push(inJob());
    });
    await jobs.enqueue('stats.touched', {});
    await jobs.drain();
    await jobs.run('stats.touched', {});
    expect(seen).toEqual([true, true]);
    expect(inJob()).toBe(false);
  });

  it('runs a listener of the bus as its subscriber’s work, not as the publishing job', async () => {
    const bus = new LocalBus();
    const seen: boolean[] = [];
    bus.subscribe('project.1', () => {
      seen.push(inJob());
      setTimeout(() => seen.push(inJob()), 0);
    });
    await asJob(() => bus.publish('project.1', {}));
    await tick();
    expect(seen).toEqual([false, false]);
  });
});

/** Without Redis the queue in memory is bounded (L5): beyond it a job is refused, not kept. */
describe('the bounded queue without Redis', () => {
  const make = () => {
    const { REDIS_URL: _redis, ...env } = process.env;
    return new JobsService(loadConfig({ ...env, JOB_CONCURRENCY: '2' }), 'api');
  };
  /** A handler that waits until `open` is called. */
  const gate = () => {
    let open!: () => void;
    const until = new Promise<void>((ok) => (open = ok));
    return { open, until };
  };
  const status = (e: unknown) => (e as { getStatus?: () => number }).getStatus?.();
  const body = (e: unknown) => (e as { getResponse: () => unknown }).getResponse();

  it(`keeps at most ${INLINE_QUEUE_MAX} jobs queued or running, then refuses with 503 BUSY`, async () => {
    const jobs = make();
    const g = gate();
    let ran = 0;
    jobs.register('exports.build', async () => {
      await g.until;
      ran++;
    });
    for (let k = 0; k < INLINE_QUEUE_MAX; k++) await jobs.enqueue('exports.build', { k });
    expect(jobs.backlog).toBe(INLINE_QUEUE_MAX);
    const refused = await jobs.enqueue('exports.build', { k: 'one more' }).catch((e: unknown) => e);
    expect(status(refused)).toBe(503);
    expect(body(refused)).toMatchObject({ code: 'BUSY' });
    expect(() => jobs.assertRoom()).toThrow();
    // `offer` never fails its caller: it says the job was not queued.
    expect(await jobs.offer('exports.build', { k: 'offered' })).toBe(false);
    g.open();
    await jobs.drain();
    expect(ran).toBe(INLINE_QUEUE_MAX);
    expect(jobs.backlog).toBe(0);
    // Room again once they are done.
    expect(() => jobs.assertRoom()).not.toThrow();
    expect(await jobs.offer('exports.build', { k: 'later' })).toBe(true);
    await jobs.drain();
    expect(ran).toBe(INLINE_QUEUE_MAX + 1);
  });

  it('counts running jobs and waiting ones, and takes a job already waiting again when full', async () => {
    const jobs = make();
    const g = gate();
    jobs.register('stats.touched', () => g.until);
    await jobs.enqueue('stats.touched', {}, { jobId: 'day', delayMs: 60_000 });
    for (let k = 1; k < INLINE_QUEUE_MAX; k++) await jobs.enqueue('stats.touched', { k });
    expect(jobs.backlog).toBe(INLINE_QUEUE_MAX);
    // The same job id while it waits is the same job: no error, nothing more kept.
    await expect(
      jobs.enqueue('stats.touched', {}, { jobId: 'day', delayMs: 60_000 }),
    ).resolves.toBeUndefined();
    expect(jobs.backlog).toBe(INLINE_QUEUE_MAX);
    await expect(jobs.enqueue('stats.touched', { k: 'new' })).rejects.toMatchObject({
      response: { code: 'BUSY' },
    });
    g.open();
    await jobs.drain();
    expect(jobs.backlog).toBe(0);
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

  /**
   * An engine whose application lock is free, or held by another process (`held`), with the
   * recorded runs of the schedules (`runs`, by job).
   */
  const engine = (held = new Set<string>(), runs = new Map<string, Date>()) => {
    const locks: string[] = [];
    const fake = {
      withAppLock: async <T>(resource: string, fn: () => Promise<T>) => {
        locks.push(resource);
        if (held.has(resource)) return { ran: false as const };
        return { ran: true as const, value: await fn() };
      },
      scheduleLastRun: async (name: string) => runs.get(name) ?? null,
      recordScheduleRun: async (name: string, at: Date, onlyIfNew = false) => {
        const last = runs.get(name);
        if (!last || (!onlyIfNew && last < at)) runs.set(name, at);
      },
    };
    return { engine: fake as unknown as Engine, locks, runs };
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
    await jobs.close();
  });

  it('finds the run a cron schedule missed within a day, if a run was recorded before it', () => {
    const at = (iso: string) => new Date(iso);
    const now = at('2026-03-01T09:00:00Z');
    expect(prevCronRun('0 2 * * *', now)).toEqual(at('2026-03-01T02:00:00Z'));
    expect(missedRun('0 2 * * *', at('2026-02-28T02:00:05Z'), now)).toEqual(
      at('2026-03-01T02:00:00Z'),
    );
    // It ran at its time (or later): nothing missed.
    expect(missedRun('0 2 * * *', at('2026-03-01T02:00:00Z'), now)).toBeNull();
    expect(missedRun('0 2 * * *', at('2026-03-01T08:00:00Z'), now)).toBeNull();
    // Never recorded: a first start runs nothing early.
    expect(missedRun('0 2 * * *', null, now)).toBeNull();
    // Missed more than a day ago: the next time comes first.
    expect(
      missedRun('0 2 1 * *', at('2026-01-01T02:00:00Z'), at('2026-02-03T00:00:00Z')),
    ).toBeNull();
  });

  it('makes up at start a daily run missed while no process ran, once, and records it', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-01T09:00:00Z'));
    const recorded = new Map([['stats.nightly', new Date('2026-02-28T02:00:01Z')]]);
    const { engine: e, locks } = engine(new Set(), recorded);
    const jobs = make(e);
    const runs: string[] = [];
    jobs.register('stats.nightly', async () => {
      runs.push(new Date().toISOString());
    });
    jobs.schedule('stats.nightly', { cron: '0 2 * * *' });
    await jobs.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(10);
    expect(runs).toEqual(['2026-03-01T09:00:00.000Z']);
    expect(locks).toEqual(['wansurvey-job:stats.nightly']);
    expect(recorded.get('stats.nightly')).toEqual(new Date('2026-03-01T09:00:00Z'));
    // Then at its own time, as always.
    await vi.advanceTimersByTimeAsync(17 * 3600_000);
    expect(runs).toEqual(['2026-03-01T09:00:00.000Z', '2026-03-02T02:00:00.000Z']);
    expect(recorded.get('stats.nightly')).toEqual(new Date('2026-03-02T02:00:00Z'));
    await jobs.close();
  });

  it('runs nothing early at a first start or when nothing was missed', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-01T09:00:00Z'));
    const recorded = new Map([['b', new Date('2026-03-01T02:00:00Z')]]);
    const { engine: e } = engine(new Set(), recorded);
    const jobs = make(e);
    let runs = 0;
    for (const name of ['a', 'b']) {
      jobs.register(name, async () => {
        runs++;
      });
      jobs.schedule(name, { cron: '0 2 * * *' });
    }
    await jobs.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(runs).toBe(0);
    // The first start only records the schedule, from now.
    expect(recorded.get('a')).toEqual(new Date('2026-03-01T09:00:00Z'));
    await jobs.close();
  });

  it('does not make up a run another process made up meanwhile', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-01T09:00:00Z'));
    const recorded = new Map([['stats.nightly', new Date('2026-02-28T02:00:00Z')]]);
    const { engine: e } = engine(new Set(), recorded);
    // Another process records its run once this one has read the old record, before the lock.
    const read = e.scheduleLastRun.bind(e);
    let reads = 0;
    (e as { scheduleLastRun: (n: string) => Promise<Date | null> }).scheduleLastRun = async (n) => {
      const r = await read(n);
      if (++reads === 1) recorded.set(n, new Date('2026-03-01T08:59:59Z'));
      return r;
    };
    const jobs = make(e);
    let runs = 0;
    jobs.register('stats.nightly', async () => {
      runs++;
    });
    jobs.schedule('stats.nightly', { cron: '0 2 * * *' });
    await jobs.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(10);
    expect(reads).toBe(2);
    expect(runs).toBe(0);
    await jobs.close();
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
    await jobs.close();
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
    await jobs.close();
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
    await jobs.close();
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
