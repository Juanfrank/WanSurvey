/**
 * The decisions of the multi-process mode (`WEB_CONCURRENCY`), apart from `node:cluster` so they
 * can be tested: how many HTTP processes, when a worker that died is started again, and when the
 * primary gives up.
 */

/** The most HTTP worker processes one instance runs. */
export const WEB_CONCURRENCY_MAX = 64;

/**
 * `WEB_CONCURRENCY`: a whole number from 1 to WEB_CONCURRENCY_MAX, or `auto` for one per core
 * the process may use (`os.availableParallelism()`, at most WEB_CONCURRENCY_MAX). Not set: 1.
 * Null when the value is neither.
 */
export function parseWebConcurrency(raw: string | undefined, cores: number): number | null {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === '') return 1;
  if (v === 'auto') return Math.min(Math.max(1, Math.floor(cores)), WEB_CONCURRENCY_MAX);
  if (!/^\d+$/.test(v)) return null;
  const n = Number(v);
  return n >= 1 && n <= WEB_CONCURRENCY_MAX ? n : null;
}

export interface RestartOptions {
  /** Exits counted together: more than `maxExits` within it and the primary gives up. */
  windowMs: number;
  maxExits: number;
  /** The wait before the first restart, doubled for each exit within the window, at most `maxDelayMs`. */
  baseDelayMs: number;
  maxDelayMs: number;
}

export const RESTART_DEFAULTS: RestartOptions = {
  windowMs: 60_000,
  maxExits: 5,
  baseDelayMs: 1_000,
  maxDelayMs: 30_000,
};

export type RestartDecision = { action: 'restart'; delayMs: number } | { action: 'give-up' };

/**
 * What to do when a worker exits without being asked to: start another after a wait that grows
 * with the exits of the last `windowMs` (of any worker), or, once `maxExits` came within it (the
 * workers die right after they start: a setting, the database, a bug), give up so that the
 * platform restarts the whole instance and the log says why.
 */
export class RestartPolicy {
  private exits: number[] = [];

  constructor(private readonly options: RestartOptions = RESTART_DEFAULTS) {}

  onExit(now: number): RestartDecision {
    const { windowMs, maxExits, baseDelayMs, maxDelayMs } = this.options;
    this.exits = [...this.exits.filter((t) => now - t < windowMs), now];
    if (this.exits.length >= maxExits) return { action: 'give-up' };
    return {
      action: 'restart',
      delayMs: Math.min(baseDelayMs * 2 ** (this.exits.length - 1), maxDelayMs),
    };
  }
}

/** The message a worker sends the primary to say it still runs (`cluster/worker.ts`). */
export const ALIVE_MESSAGE = 'wansurvey:alive';

export const isAliveMessage = (m: unknown): boolean =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === ALIVE_MESSAGE;

/** How often a worker says it still runs: four times within WORKER_STALL_MS, at most every 5 s. */
export const heartbeatMs = (stallMs: number) =>
  Math.max(250, Math.min(5_000, Math.floor(stallMs / 4)));

/**
 * The workers that have said nothing for longer than `stallMs` (0: never): their event loop is
 * stuck (an endless loop, a synchronous call that never returns) or the process was stopped, so
 * they no longer answer the requests `node:cluster` keeps handing them. `lastSeen` maps each
 * worker's number to when it last spoke (or was forked).
 */
export function stalledWorkers(
  lastSeen: ReadonlyMap<number, number>,
  now: number,
  stallMs: number,
) {
  if (stallMs <= 0) return [];
  return [...lastSeen].filter(([, at]) => now - at > stallMs).map(([index]) => index);
}

/** The settings that decide how many database connections one process may open. */
export interface PoolSettings {
  DB_POOL_MAX: number;
  JOB_CONCURRENCY: number;
  HEAVY_JOB_CONCURRENCY: number;
  REDIS_URL?: string | undefined;
}

/**
 * The most database connections one instance of the API opens: per HTTP process its pool
 * (`DB_POOL_MAX`), the jobs' pool when there is no Redis (2 × (JOB_CONCURRENCY +
 * HEAVY_JOB_CONCURRENCY), `db/engine.ts`) and the health check's connection; times the processes.
 * The primary of the multi-process mode opens none once the workers run.
 */
export function connectionBudget(config: PoolSettings, processes: number) {
  const jobs = config.REDIS_URL ? 0 : 2 * (config.JOB_CONCURRENCY + config.HEAVY_JOB_CONCURRENCY);
  const perProcess = config.DB_POOL_MAX + jobs + 1;
  return { perProcess, jobs, total: perProcess * processes };
}
