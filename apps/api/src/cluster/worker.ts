import cluster from 'node:cluster';
import { ALIVE_MESSAGE } from './policy.js';

/**
 * The environment variable the primary gives each HTTP worker it forks: the worker's number,
 * 1 to WEB_CONCURRENCY. A worker started again in place of one that died gets the same number.
 */
export const WORKER_INDEX_ENV = 'WANSURVEY_WEB_WORKER';

/** The environment variable that tells a worker how often to say it still runs (ms; absent: never). */
export const HEARTBEAT_ENV = 'WANSURVEY_HEARTBEAT_MS';

/** This process's number when it is an HTTP worker of the multi-process mode; null otherwise. */
export function webWorkerIndex(): number | null {
  if (!cluster.isWorker) return null;
  const n = Number(process.env[WORKER_INDEX_ENV]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Whether this process arms the schedules and the start runs of the jobs when it runs them itself
 * (no Redis): a single process does, and of the workers of the multi-process mode only worker 1,
 * so that one instance runs each schedule once, as before. Jobs that requests queue run in the
 * worker that took the request.
 */
export function runsSchedules(): boolean {
  const n = webWorkerIndex();
  return n === null || n === 1;
}

/**
 * In an HTTP worker, tells the primary every HEARTBEAT_ENV ms that this process still runs. The
 * timer runs on the event loop, so a worker whose loop is stuck stops sending it, and the primary
 * kills it after WORKER_STALL_MS (`cluster/primary.ts`). It never keeps the process alive.
 */
export function startHeartbeat(): void {
  const every = Number(process.env[HEARTBEAT_ENV]);
  if (webWorkerIndex() === null || !(every > 0) || !process.send) return;
  const beat = () => {
    if (process.connected) process.send?.({ type: ALIVE_MESSAGE }, undefined, {}, () => undefined);
  };
  beat();
  setInterval(beat, every).unref();
}
