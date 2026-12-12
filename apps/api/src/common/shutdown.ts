import type { Server } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { log } from './log.js';
import { isLiveStream } from './web.js';
import { sendError } from './problem.js';

/**
 * Graceful shutdown (SIGTERM from a restart, a deploy or a slot swap), in this order:
 * 1. HTTP stops taking requests: the server stops listening, idle keep-alive connections close,
 *    and a request that still arrives on an open connection is answered 503 BUSY with
 *    `Connection: close` (`HttpShutdown`, from Nest's `beforeClose`, before any hook).
 * 2. Requests under way finish, within their share of SHUTDOWN_TIMEOUT_MS (live dashboard streams
 *    are not waited for: they are ended next).
 * 3. The live dashboard streams end (`LiveService.beforeApplicationShutdown`; up to 2 s to send
 *    their end), and Nest closes the server, destroying what is left of its connections
 *    (`forceCloseConnections`).
 * 4. Inline jobs finish, within their share; the worker's jobs too (`JobsService.close`).
 * 5. The bus, the rate-limit storage, Redis and the database pool close (`ShutdownSequence`, in
 *    `onApplicationShutdown`, after HTTP is closed).
 * The watchdog exits the process at SHUTDOWN_TIMEOUT_MS whatever is still waiting.
 */

/** The part of SHUTDOWN_TIMEOUT_MS given to requests under way (API) or to jobs (API, worker). */
export const httpDrainMs = (timeoutMs: number) => Math.floor(timeoutMs * 0.4);
export const jobsDrainMs = (timeoutMs: number, role: 'api' | 'worker') =>
  Math.floor(timeoutMs * (role === 'worker' ? 0.8 : 0.4));

const CONTEXT = { context: 'Shutdown' };

/** Resolves when `p` settles or after `ms`, whichever is first; says which. */
export async function within(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((ok) => {
    timer = setTimeout(() => ok(false), ms);
    timer.unref();
  });
  try {
    return await Promise.race([p.then(() => true as const), late]);
  } finally {
    clearTimeout(timer);
  }
}

export class HttpShutdown {
  private closing = false;
  /** Requests under way, live streams apart; and the live streams. */
  private readonly inFlight = new Set<Response>();
  private readonly streams = new Set<Response>();
  private readonly waiters = new Set<() => void>();

  constructor(
    private readonly server: Server,
    private readonly drainMs: number,
  ) {}

  get isClosing() {
    return this.closing;
  }

  /** First of the middleware: counts requests, and refuses new ones once closing. */
  readonly middleware = (req: Request, res: Response, next: NextFunction) => {
    if (this.closing) {
      res.setHeader('Connection', 'close');
      res.setHeader('Retry-After', '2');
      sendError(req, res, 503, {
        statusCode: 503,
        code: 'BUSY',
        message: 'The server is restarting; please try again in a moment',
      });
      return;
    }
    const set = isLiveStream(req.method, req.path) ? this.streams : this.inFlight;
    set.add(res);
    const done = () => {
      set.delete(res);
      for (const w of this.waiters) w();
    };
    res.on('finish', done);
    res.on('close', done);
    next();
  };

  /** Resolves when `set` is empty, or false after `ms`. */
  private async emptied(set: Set<Response>, ms: number): Promise<boolean> {
    if (!set.size) return true;
    let check!: () => void;
    const empty = new Promise<void>((ok) => (check = () => !set.size && ok()));
    this.waiters.add(check);
    try {
      return await within(empty, ms);
    } finally {
      this.waiters.delete(check);
    }
  }

  /**
   * Stops taking requests and waits (up to the drain time) for those under way. Their answers
   * close their connections, so no client sends another request down them.
   */
  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    // Not listening any more; the callback (when every connection has ended) is Nest's concern.
    if (this.server.listening) this.server.close();
    this.server.closeIdleConnections();
    for (const res of this.inFlight) if (!res.headersSent) res.setHeader('Connection', 'close');
    const n = this.inFlight.size;
    log().info(CONTEXT, `HTTP closed to new requests; ${n} under way`);
    if (!n) return;
    if (await this.emptied(this.inFlight, this.drainMs))
      log().info(CONTEXT, 'Requests under way finished');
    else
      log().warn(
        CONTEXT,
        `${this.inFlight.size} requests still under way after ${this.drainMs} ms: their connections are closed`,
      );
  }

  /**
   * Before the remaining connections are destroyed: the live streams, ended by their service,
   * get a moment to send their end, so dashboards see a clean close rather than a reset.
   */
  async streamsEnded(ms = 2_000): Promise<void> {
    await this.emptied(this.streams, ms);
  }
}

/**
 * On SIGTERM (or SIGINT), exits the process after `timeoutMs` if the graceful shutdown has not
 * finished by then (a hook that hangs, a job that never ends), and at once on a second signal.
 * The timer does not keep the process alive. Returns the function that removes the listeners.
 */
export function armShutdownWatchdog(
  timeoutMs: number,
  exit: (code: number) => void = (code) => process.exit(code),
  signals: NodeJS.Signals[] = ['SIGTERM', 'SIGINT'],
): () => void {
  let armed = false;
  const onSignal = (signal: NodeJS.Signals) => {
    // A second signal (Ctrl-C again): no more waiting.
    if (armed) {
      log().warn(CONTEXT, `${signal} again: exiting now`);
      return exit(1);
    }
    armed = true;
    log().info(CONTEXT, `${signal} received: shutting down (at most ${timeoutMs} ms)`);
    setTimeout(() => {
      log().warn(CONTEXT, `Not finished after ${timeoutMs} ms: exiting now`);
      exit(0);
    }, timeoutMs).unref();
  };
  for (const s of signals) process.on(s, onSignal);
  return () => {
    for (const s of signals) process.off(s, onSignal);
  };
}
