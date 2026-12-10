import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectionBudget,
  heartbeatMs,
  parseWebConcurrency,
  RestartPolicy,
  stalledWorkers,
  WEB_CONCURRENCY_MAX,
} from '../src/cluster/policy.js';
import { loadConfig } from '../src/config.js';
import { ClusterBus, type ClusterPort } from '../src/jobs/bus.js';

/** The fake workers `node:cluster` forks in these tests. */
const forked: FakeWorker[] = [];
class FakeWorker extends EventEmitter {
  static next = 100;
  readonly process = { pid: FakeWorker.next++, kill: vi.fn((s: string) => this.killed.push(s)) };
  readonly killed: string[] = [];
  readonly sent: unknown[] = [];
  connected = true;
  constructor(readonly env: Record<string, string>) {
    super();
  }
  isConnected() {
    return this.connected;
  }
  send(m: unknown) {
    this.sent.push(m);
    return true;
  }
  /** The process ends. */
  die(code: number | null, signal: string | null = null) {
    this.connected = false;
    this.emit('exit', code, signal);
  }
}
vi.mock('node:cluster', () => ({
  default: {
    isWorker: false,
    fork: (env: Record<string, string>) => {
      const w = new FakeWorker(env);
      forked.push(w);
      return w;
    },
  },
}));

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
const base = {
  NODE_ENV: 'development',
  LOCAL_LOGIN_ENABLED: 'true',
  DATABASE_URL: 'mssql://u:p@localhost:1433/db',
  ENCRYPTION_KEY: KEY,
} as NodeJS.ProcessEnv;

describe('WEB_CONCURRENCY', () => {
  it('is 1 unless set, a whole number, or auto for the cores', () => {
    expect(parseWebConcurrency(undefined, 8)).toBe(1);
    expect(parseWebConcurrency('', 8)).toBe(1);
    expect(parseWebConcurrency(' 3 ', 8)).toBe(3);
    expect(parseWebConcurrency('auto', 8)).toBe(8);
    expect(parseWebConcurrency('AUTO', 2)).toBe(2);
    expect(parseWebConcurrency('auto', 0)).toBe(1);
    expect(parseWebConcurrency('auto', 512)).toBe(WEB_CONCURRENCY_MAX);
  });

  it('refuses anything else', () => {
    for (const v of ['0', '-1', '1.5', 'two', `${WEB_CONCURRENCY_MAX + 1}`, 'auto2'])
      expect(parseWebConcurrency(v, 8)).toBeNull();
  });

  it('is read by the configuration', () => {
    expect(loadConfig(base).WEB_CONCURRENCY).toBe(1);
    expect(loadConfig({ ...base, WEB_CONCURRENCY: '' }).WEB_CONCURRENCY).toBe(1);
    expect(loadConfig({ ...base, WEB_CONCURRENCY: '4' }).WEB_CONCURRENCY).toBe(4);
    expect(loadConfig({ ...base, WEB_CONCURRENCY: 'auto' }).WEB_CONCURRENCY).toBeGreaterThan(0);
    expect(() => loadConfig({ ...base, WEB_CONCURRENCY: '0' })).toThrow(
      /WEB_CONCURRENCY: a whole number from 1 to 64, or auto/,
    );
  });
});

describe('restarting workers', () => {
  const policy = () =>
    new RestartPolicy({ windowMs: 60_000, maxExits: 5, baseDelayMs: 1000, maxDelayMs: 4000 });

  it('waits longer for each exit within the window, up to the most', () => {
    const p = policy();
    expect(p.onExit(0)).toEqual({ action: 'restart', delayMs: 1000 });
    expect(p.onExit(1000)).toEqual({ action: 'restart', delayMs: 2000 });
    expect(p.onExit(2000)).toEqual({ action: 'restart', delayMs: 4000 });
    expect(p.onExit(3000)).toEqual({ action: 'restart', delayMs: 4000 });
  });

  it('gives up at the fifth exit within the window', () => {
    const p = policy();
    for (let i = 0; i < 4; i++) expect(p.onExit(i * 10_000).action).toBe('restart');
    expect(p.onExit(40_000)).toEqual({ action: 'give-up' });
  });

  it('forgets exits older than the window', () => {
    const p = policy();
    for (let i = 0; i < 4; i++) p.onExit(i * 1000);
    // A minute after the last four: a first exit again.
    expect(p.onExit(64_000)).toEqual({ action: 'restart', delayMs: 1000 });
    // Exits spread out never add up to giving up.
    for (let t = 200_000; t < 2_000_000; t += 61_000)
      expect(p.onExit(t)).toEqual({ action: 'restart', delayMs: 1000 });
  });
});

describe('workers that hang', () => {
  it('are those silent for longer than the stall time; 0 finds none', () => {
    const seen = new Map([
      [1, 10_000],
      [2, 1_000],
      [3, 9_000],
    ]);
    expect(stalledWorkers(seen, 11_000, 2_000)).toEqual([2]);
    expect(stalledWorkers(seen, 11_000, 1_999)).toEqual([2, 3]);
    expect(stalledWorkers(seen, 11_000, 0)).toEqual([]);
  });

  it('say they run four times within the stall time, at most every 5 s', () => {
    expect(heartbeatMs(60_000)).toBe(5_000);
    expect(heartbeatMs(8_000)).toBe(2_000);
    expect(heartbeatMs(2_000)).toBe(500);
  });
});

describe('database connections of an instance', () => {
  const pools = { DB_POOL_MAX: 10, JOB_CONCURRENCY: 4, HEAVY_JOB_CONCURRENCY: 1 };
  it('counts the pool, the jobs pool without Redis and the health check, per worker', () => {
    expect(connectionBudget(pools, 1)).toEqual({ perProcess: 21, jobs: 10, total: 21 });
    expect(connectionBudget(pools, 4)).toEqual({ perProcess: 21, jobs: 10, total: 84 });
    expect(connectionBudget({ ...pools, REDIS_URL: 'redis://localhost' }, 3)).toEqual({
      perProcess: 11,
      jobs: 0,
      total: 33,
    });
  });
});

describe('ClusterBus', () => {
  class FakePort extends EventEmitter implements ClusterPort {
    readonly out: unknown[] = [];
    connected = true;
    send = (m: unknown, _h?: undefined, _o?: object, cb?: (e: Error | null) => void) => {
      this.out.push(m);
      cb?.(null);
      return true;
    };
  }

  it('delivers here at once and sends the notice to the primary', async () => {
    const port = new FakePort();
    const bus = new ClusterBus(port);
    const got: unknown[] = [];
    bus.subscribe('project:1', (m) => got.push(m));
    await bus.publish('project:1', { day: '2026-12-09' });
    expect(got).toEqual([{ day: '2026-12-09' }]);
    expect(port.out).toEqual([
      { type: 'wansurvey:bus', channel: 'project:1', message: { day: '2026-12-09' } },
    ]);
    await bus.close();
  });

  it("hears the other workers' notices, and nothing else", async () => {
    const port = new FakePort();
    const bus = new ClusterBus(port);
    const got: unknown[] = [];
    bus.subscribe('sso-config', (m) => got.push(m));
    port.emit('message', {
      type: 'wansurvey:bus',
      channel: 'sso-config',
      message: { tenantId: 't' },
    });
    port.emit('message', { type: 'other', channel: 'sso-config', message: {} });
    port.emit('message', 'text');
    expect(got).toEqual([{ tenantId: 't' }]);
    await bus.close();
    port.emit('message', { type: 'wansurvey:bus', channel: 'sso-config', message: { x: 1 } });
    expect(got).toHaveLength(1);
  });

  it('publishes here only once the channel to the primary is closed (shutdown)', async () => {
    const port = new FakePort();
    port.connected = false;
    const bus = new ClusterBus(port);
    const got: unknown[] = [];
    bus.subscribe('c', (m) => got.push(m));
    await bus.publish('c', { a: 1 });
    expect(got).toHaveLength(1);
    expect(port.out).toEqual([]);
  });
});

describe('the primary', () => {
  let exits: number[];
  const signals = ['SIGTERM', 'SIGINT'] as const;
  const before = new Map(signals.map((s) => [s, process.listeners(s)]));

  beforeEach(() => {
    vi.useFakeTimers();
    forked.length = 0;
    exits = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    // The primary's signal handlers, removed so the test runner keeps its own.
    for (const s of signals)
      for (const l of process.listeners(s))
        if (!before.get(s)?.includes(l)) process.off(s, l as () => void);
  });

  const start = async (workers = 2, stallMs?: number) => {
    const { runPrimary } = await import('../src/cluster/primary.js');
    runPrimary({
      workers,
      shutdownTimeoutMs: 10_000,
      stallMs,
      port: 3000,
      restart: { windowMs: 60_000, maxExits: 3, baseDelayMs: 1000, maxDelayMs: 8000 },
      exit: (code) => exits.push(code),
    });
  };

  it('forks the workers with their numbers', async () => {
    await start(3);
    expect(forked.map((w) => w.env.WANSURVEY_WEB_WORKER)).toEqual(['1', '2', '3']);
  });

  it("passes a worker's bus notices to the other workers only", async () => {
    await start(3);
    const [a, b, c] = forked as [FakeWorker, FakeWorker, FakeWorker];
    const notice = { type: 'wansurvey:bus', channel: 'project:1', message: { n: 1 } };
    a.emit('message', notice);
    a.emit('message', { type: 'something else' });
    expect(a.sent).toEqual([]);
    expect(b.sent).toEqual([notice]);
    expect(c.sent).toEqual([notice]);
  });

  it('starts a worker that died again, with the same number, after the wait', async () => {
    await start(2);
    const first = forked[1] as FakeWorker;
    first.die(1);
    expect(forked).toHaveLength(2);
    vi.advanceTimersByTime(999);
    expect(forked).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(forked).toHaveLength(3);
    expect(forked[2]?.env.WANSURVEY_WEB_WORKER).toBe('2');
    // The next exit within the minute waits twice as long.
    (forked[2] as FakeWorker).die(null, 'SIGKILL');
    vi.advanceTimersByTime(1999);
    expect(forked).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(forked).toHaveLength(4);
    expect(exits).toEqual([]);
  });

  it('gives up when the workers keep dying: stops the others and exits with 1', async () => {
    await start(2);
    for (let i = 0; i < 2; i++) {
      (forked[forked.length - 1] as FakeWorker).die(1);
      vi.advanceTimersByTime(10_000);
    }
    const alive = forked.filter((w) => w.connected);
    expect(alive).toHaveLength(2);
    (alive[1] as FakeWorker).die(1);
    // The one left is asked to stop; once it has, the primary exits with 1.
    expect((alive[0] as FakeWorker).killed).toEqual(['SIGTERM']);
    expect(exits).toEqual([]);
    (alive[0] as FakeWorker).die(0);
    expect(exits).toEqual([1]);
    // Nothing is started again meanwhile.
    vi.advanceTimersByTime(60_000);
    expect(forked.filter((w) => w.connected)).toHaveLength(0);
  });

  it('on SIGTERM, stops every worker and exits once they have', async () => {
    await start(2);
    process.emit('SIGTERM', 'SIGTERM');
    for (const w of forked) expect(w.killed).toEqual(['SIGTERM']);
    (forked[0] as FakeWorker).die(0);
    expect(exits).toEqual([]);
    (forked[1] as FakeWorker).die(0);
    expect(exits).toEqual([0]);
    expect(forked).toHaveLength(2);
  });

  it('kills the workers still running after their shutdown time', async () => {
    await start(2);
    process.emit('SIGINT', 'SIGINT');
    (forked[0] as FakeWorker).die(0);
    // A second signal is passed on (the worker's watchdog then exits at once).
    process.emit('SIGTERM', 'SIGTERM');
    expect((forked[1] as FakeWorker).killed).toEqual(['SIGTERM', 'SIGTERM']);
    vi.advanceTimersByTime(15_000);
    expect((forked[1] as FakeWorker).killed).toContain('SIGKILL');
    expect(exits).toEqual([0]);
  });

  it('a restart waiting when the stop comes is dropped', async () => {
    await start(2);
    (forked[0] as FakeWorker).die(1);
    process.emit('SIGTERM', 'SIGTERM');
    (forked[1] as FakeWorker).die(0);
    expect(exits).toEqual([0]);
    vi.advanceTimersByTime(10_000);
    expect(forked).toHaveLength(2);
  });

  it('kills a worker that says nothing for longer than WORKER_STALL_MS, then starts another', async () => {
    await start(2, 8_000);
    const [a, b] = forked as [FakeWorker, FakeWorker];
    expect(a.env.WANSURVEY_HEARTBEAT_MS).toBe('2000');
    // Worker 1 keeps saying it runs; worker 2 is silent.
    for (let t = 0; t < 8_000; t += 2_000) {
      a.emit('message', { type: 'wansurvey:alive' });
      vi.advanceTimersByTime(2_000);
    }
    expect(a.killed).toEqual([]);
    expect(b.killed).toEqual([]);
    a.emit('message', { type: 'wansurvey:alive' });
    vi.advanceTimersByTime(2_000);
    expect(a.killed).toEqual([]);
    expect(b.killed).toEqual(['SIGKILL']);
    // Its notice is not passed on as a bus notice; it is killed once only.
    expect(b.sent).toEqual([]);
    vi.advanceTimersByTime(4_000);
    expect(b.killed).toEqual(['SIGKILL']);
    b.die(null, 'SIGKILL');
    vi.advanceTimersByTime(1_000);
    expect(forked).toHaveLength(3);
    expect(forked[2]?.env.WANSURVEY_WEB_WORKER).toBe('2');
  });

  it('kills no worker while stopping, nor without a stall time', async () => {
    await start(2);
    expect((forked[0] as FakeWorker).env.WANSURVEY_HEARTBEAT_MS).toBeUndefined();
    vi.advanceTimersByTime(600_000);
    for (const w of forked) expect(w.killed).toEqual([]);
    process.emit('SIGTERM', 'SIGTERM');
    vi.advanceTimersByTime(14_000);
    for (const w of forked) expect(w.killed).toEqual(['SIGTERM']);
  });
});
