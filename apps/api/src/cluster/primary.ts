import cluster, { type Worker } from 'node:cluster';
import { log } from '../common/log.js';
import { isClusterBusMessage } from '../jobs/bus.js';
import { RESTART_DEFAULTS, RestartPolicy, type RestartOptions } from './policy.js';
import { WORKER_INDEX_ENV } from './worker.js';

const CONTEXT = { context: 'Cluster' };

/** Past SHUTDOWN_TIMEOUT_MS, the workers' own watchdogs have had their chance: this much more, then they are killed. */
const KILL_AFTER_MS = 5_000;

export interface PrimaryOptions {
  /** HTTP worker processes (WEB_CONCURRENCY, more than 1). */
  workers: number;
  /** Each worker's graceful shutdown (SHUTDOWN_TIMEOUT_MS): the primary waits that, and a little more. */
  shutdownTimeoutMs: number;
  port: number;
  restart?: RestartOptions;
  /** For tests. */
  exit?: (code: number) => void;
}

/**
 * The primary process of the multi-process mode (WEB_CONCURRENCY > 1), once the one-time work of
 * the start is done (migrations, the first administrator, the checks): it forks the HTTP workers,
 * which share the port (`node:cluster` hands each new connection to one of them in turn), and
 * then only watches them. It serves no HTTP and opens no database connection.
 *
 * - A worker that exits without being asked to is started again with the same number, after a
 *   wait that grows with the exits of the last minute; at the fifth within a minute the primary
 *   stops the others and exits with 1, so that the platform starts the instance again.
 * - SIGTERM or SIGINT: each worker gets SIGTERM and runs its own graceful shutdown
 *   (common/shutdown.ts); the primary exits once they all have, or kills what is left
 *   KILL_AFTER_MS after SHUTDOWN_TIMEOUT_MS. A second signal is passed on too (the workers then
 *   exit at once).
 * - Without Redis it passes each worker's bus notices to the others (`ClusterBus`).
 */
export function runPrimary(options: PrimaryOptions): void {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const policy = new RestartPolicy(options.restart ?? RESTART_DEFAULTS);
  const byIndex = new Map<number, Worker>();
  const restarts = new Set<ReturnType<typeof setTimeout>>();
  let stopping = false;
  let exitCode = 0;
  let listening = 0;

  const fork = (index: number) => {
    const worker = cluster.fork({ [WORKER_INDEX_ENV]: String(index) });
    const pid = worker.process.pid;
    byIndex.set(index, worker);
    worker.on('message', (m: unknown) => {
      if (!isClusterBusMessage(m)) return;
      for (const other of byIndex.values())
        if (other !== worker && other.isConnected())
          try {
            other.send(m, undefined, {}, () => undefined);
          } catch {
            // That worker is going: what it missed it reads again (the bus is best effort).
          }
    });
    worker.once('listening', () => {
      log().info(CONTEXT, `Worker ${index} (pid ${pid}) listening`);
      if (++listening === options.workers)
        log().info(CONTEXT, `All ${options.workers} workers listening on port ${options.port}`);
    });
    worker.once('exit', (code, signal) => {
      if (byIndex.get(index) === worker) byIndex.delete(index);
      const how = signal ? `signal ${signal}` : `code ${code}`;
      if (stopping) {
        log().info(CONTEXT, `Worker ${index} (pid ${pid}) stopped (${how})`);
        if (!byIndex.size) done();
        return;
      }
      const decision = policy.onExit(Date.now());
      if (decision.action === 'give-up') {
        log().error(
          CONTEXT,
          `Worker ${index} (pid ${pid}) exited (${how}); the workers keep exiting (${(options.restart ?? RESTART_DEFAULTS).maxExits} within ${(options.restart ?? RESTART_DEFAULTS).windowMs / 1000} s): stopping this instance so that it is started again`,
        );
        stop(1);
        return;
      }
      log().warn(
        CONTEXT,
        `Worker ${index} (pid ${pid}) exited (${how}); another starts in ${decision.delayMs} ms`,
      );
      const t = setTimeout(() => {
        restarts.delete(t);
        if (!stopping) fork(index);
      }, decision.delayMs);
      restarts.add(t);
    });
  };

  const done = () => {
    log().info(CONTEXT, 'Every worker has stopped');
    exit(exitCode);
  };

  const stop = (code: number) => {
    if (stopping) {
      log().warn(CONTEXT, 'Asked again: the workers stop now');
      for (const w of byIndex.values()) w.process.kill('SIGTERM');
      return;
    }
    stopping = true;
    exitCode = code;
    for (const t of restarts) clearTimeout(t);
    restarts.clear();
    if (!byIndex.size) return done();
    log().info(
      CONTEXT,
      `Stopping ${byIndex.size} workers (each within ${options.shutdownTimeoutMs} ms)`,
    );
    for (const w of byIndex.values()) w.process.kill('SIGTERM');
    setTimeout(() => {
      if (!byIndex.size) return;
      log().warn(CONTEXT, `${byIndex.size} workers still running: killed`);
      for (const w of byIndex.values()) w.process.kill('SIGKILL');
      exit(exitCode);
    }, options.shutdownTimeoutMs + KILL_AFTER_MS).unref();
  };

  for (const s of ['SIGTERM', 'SIGINT'] as const)
    process.on(s, () => {
      log().info(CONTEXT, `${s} received`);
      stop(0);
    });
  log().info(CONTEXT, `Starting ${options.workers} HTTP workers (WEB_CONCURRENCY)`);
  for (let i = 1; i <= options.workers; i++) fork(i);
}
