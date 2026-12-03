import { AsyncLocalStorage } from 'node:async_hooks';
import { log } from '../../common/log.js';

/**
 * Which pool's transaction the running code is inside, so that asking the same pool for another
 * connection meanwhile is caught: a request that holds one connection and waits for a second
 * deadlocks the pool once enough of them arrive together (each holds one, none gets its second).
 * Work that belongs to the open transaction goes through its `tx`; anything else is read before
 * the transaction opens or after it ends.
 */
interface Scope {
  /** The pool the transaction holds a connection of (any object that stands for it). */
  pool: object;
  /** False once the transaction has ended: work it started and that outlives it is free. */
  open: boolean;
}

const scope = new AsyncLocalStorage<Scope>();

/** Runs `fn` as the body of a transaction on `pool` (see `checkNotNested`). */
export async function inTransactionScope<T>(pool: object, fn: () => Promise<T>): Promise<T> {
  const s: Scope = { pool, open: true };
  try {
    return await scope.run(s, fn);
  } finally {
    s.open = false;
  }
}

/**
 * Runs `fn` outside any transaction scope: for work started from inside a transaction that is
 * independent of it (fire and forget) and may take a connection of its own.
 */
export function outsideTransaction<T>(fn: () => T): T {
  return scope.exit(fn);
}

/** A connection was asked of a pool while a transaction of the same pool was open. */
export class NestedTransactionError extends Error {
  constructor() {
    super(
      'A database connection was asked for while a transaction of the same pool is open in this ' +
        'context: use the open transaction, or read before it opens',
    );
    this.name = 'NestedTransactionError';
  }
}

/** In production, how often a nested use is written at most (it may come with every request). */
const LOG_EVERY_MS = 60_000;
let lastLogged = 0;
let unlogged = 0;

/**
 * Called before taking a connection of `pool`: a nested use is an error in development and the
 * tests; in production it still runs and is logged with where it came from (at most once a
 * minute, with how many more there were).
 */
export function checkNotNested(pool: object): void {
  const s = scope.getStore();
  if (!s?.open || s.pool !== pool) return;
  const e = new NestedTransactionError();
  if (process.env.NODE_ENV !== 'production') {
    log().error({ context: 'Database', err: e }, e.message);
    throw e;
  }
  const now = Date.now();
  if (now - lastLogged < LOG_EVERY_MS) {
    unlogged++;
    return;
  }
  const more = unlogged ? ` (and ${unlogged} more since the last report)` : '';
  lastLogged = now;
  unlogged = 0;
  log().error({ context: 'Database', err: e }, `${e.message}${more}`);
}
