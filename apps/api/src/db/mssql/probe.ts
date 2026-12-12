import * as Tedious from 'tedious';
import { CONNECT_TIMEOUT_MS, parseMssqlUrl } from './connection.js';

/** How long a health check may take for its answer (ms). */
export const PROBE_TIMEOUT_MS = 3_000;
/** How long the probe's own login may take (ms): as the pool's, as a slow login is no outage. */
const PROBE_CONNECT_TIMEOUT_MS = CONNECT_TIMEOUT_MS;

/**
 * Whether the database answers, on a connection of its own: a health check never waits in the
 * pool's queue, so a pool busy with slow requests does not make a healthy instance look dead
 * (the host would recycle it, and the next one would start with an empty pool).
 *
 * The connection stays open between checks; a check that fails on it tries once more on a new
 * one (it may have been dropped quietly, by a failover or the gateway). A login still under way
 * when a check runs out of time goes on, and the next check uses it. Checks at the same moment
 * share one. A check that takes longer than `timeoutMs` answers "down".
 */
export class MssqlProbe {
  private readonly config: Tedious.ConnectionConfiguration;
  private connection: Tedious.Connection | null = null;
  private opening: Promise<Tedious.Connection> | null = null;
  /** The connection of the login under way. */
  private pending: Tedious.Connection | null = null;
  private running: Promise<boolean> | null = null;
  private closed = false;

  constructor(
    url: string,
    appName: string,
    private readonly timeoutMs = PROBE_TIMEOUT_MS,
  ) {
    const base = parseMssqlUrl(url);
    this.config = {
      ...base,
      options: {
        ...base.options,
        appName,
        connectTimeout: Math.max(timeoutMs, PROBE_CONNECT_TIMEOUT_MS),
        requestTimeout: timeoutMs,
      },
    };
  }

  probe(): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    this.running ??= this.check().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async close(): Promise<void> {
    this.closed = true;
    // A login under way is cut short, not waited for.
    this.pending?.close();
    await this.running?.catch(() => undefined);
    this.drop();
  }

  private async check(): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    // Set by the timer: typed this way so the check below is not narrowed to its first value.
    let late = false as boolean;
    const deadline = new Promise<false>((ok) => {
      timer = setTimeout(() => {
        late = true;
        ok(false);
      }, this.timeoutMs);
    });
    const answer = this.answer(() => late).then(
      () => true,
      () => false,
    );
    try {
      const ok = await Promise.race([answer, deadline]);
      // A statement that did not come back in time may have left the connection stuck: the next
      // check opens a new one (a login still under way is kept).
      if (!ok && late && this.connection) this.drop();
      return ok;
    } finally {
      clearTimeout(timer);
    }
  }

  /** `SELECT 1`; on a connection kept from before that fails, once more on a new one. */
  private async answer(late: () => boolean): Promise<void> {
    const kept = this.connection;
    if (kept) {
      try {
        await this.select1(kept);
        return;
      } catch (e) {
        this.drop();
        if (late()) throw e;
      }
    }
    await this.select1(await this.open());
  }

  private select1(c: Tedious.Connection): Promise<void> {
    return new Promise<void>((ok, fail) => {
      c.execSql(new Tedious.Request('SELECT 1', (err) => (err ? fail(err) : ok())));
    });
  }

  /** The login under way, or a new one. */
  private open(): Promise<Tedious.Connection> {
    this.opening ??= this.login().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  private login(): Promise<Tedious.Connection> {
    const c = new Tedious.Connection(this.config);
    this.pending = c;
    // A connection that breaks between checks is forgotten (the next check opens another); the
    // listener also keeps an error event from crashing the process.
    c.on('error', () => this.forget(c));
    c.on('end', () => this.forget(c));
    return new Promise((ok, fail) => {
      c.connect((err) => {
        if (this.pending === c) this.pending = null;
        if (err || this.closed) {
          c.close();
          fail(err ?? new Error('Closed'));
          return;
        }
        this.connection = c;
        ok(c);
      });
    });
  }

  private forget(c: Tedious.Connection): void {
    if (this.connection === c) this.connection = null;
  }

  private drop(): void {
    const c = this.connection;
    this.connection = null;
    c?.close();
  }
}
