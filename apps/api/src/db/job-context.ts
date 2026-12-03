import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Whether the running code is a background job. Without Redis the jobs run inside the API process
 * (App Service from a zip); there `Engine.sql` answers with the jobs' own pool while this is set,
 * so an export or a BI refresh never takes the connections requests wait for, and its statements
 * get the worker's time limit rather than a request's. Work a job starts (a job it queues, a
 * promise it leaves running) stays in the context, which is what it should be.
 */
const context = new AsyncLocalStorage<true>();

/** Runs `fn` as job work (see above). */
export function asJob<T>(fn: () => T): T {
  return context.run(true, fn);
}

/** Whether the code runs as a job (`asJob`). */
export function inJob(): boolean {
  return context.getStore() === true;
}
