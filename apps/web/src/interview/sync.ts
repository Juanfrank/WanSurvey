import { api, ApiError } from '../api.js';
import type { LocalInterview, LocalStore } from './store.js';

/** Changes per send from an interviewer's device (the server takes up to 2000). */
const BATCH = 500;
/** Changes per send from a respondent's survey: the public routes take at most 200 (L3). */
export const RESPONDENT_BATCH = 200;

/** Said on `window` when the server refuses this device as lost or revoked (M10). */
export const DEVICE_REVOKED_EVENT = 'ws:device-revoked';

/**
 * Tells the app the server refused this device as lost or revoked: it then deletes the
 * offline data and signs out (`device/revoked.tsx`). Any other error is left alone.
 */
export function noteIfRevoked(e: unknown) {
  if (e instanceof ApiError && e.code === 'DEVICE_REVOKED' && typeof window !== 'undefined')
    window.dispatchEvent(new Event(DEVICE_REVOKED_EVENT));
}
const MAX_BACKOFF_MS = 60_000;

export interface SyncResult {
  acks: Record<string, number>;
  errors: Record<string, string>;
  /** The state version the server wrote each snapshot as (absent when none was written). */
  versions?: Record<string, number>;
  serverTime: string;
}

type Send = (body: unknown, keepalive: boolean) => Promise<SyncResult>;

const defaultSend: Send = (body, keepalive) =>
  api<SyncResult>('/interviews/sync', { method: 'POST', body, keepalive });

/**
 * Sends the outbox to the server. One send at a time; after a failure the next try waits
 * twice as long (up to a minute). Whatever is acknowledged leaves the outbox.
 */
export class Syncer {
  private running: Promise<SyncResult | null> | null = null;
  private failures = 0;
  private nextTry = 0;
  /** Problems the server reported per interview (e.g. NOT_THIS_DEVICE). */
  readonly problems = new Map<string, string>();

  constructor(
    private readonly store: LocalStore,
    private readonly deviceId: string,
    private readonly send: Send = defaultSend,
    private readonly now: () => number = Date.now,
    /** The most changes one send carries; more wait for the next. */
    private readonly batch: number = BATCH,
  ) {}

  /** True while waiting after a failure. */
  get backingOff() {
    return this.now() < this.nextTry;
  }

  /** Sends what is pending for these interviews; `force` ignores the back-off. */
  flush(ids: string[], opts: { force?: boolean; keepalive?: boolean } = {}) {
    if (this.running) return this.running;
    if (!opts.force && this.backingOff) return Promise.resolve(null);
    this.running = this.run(ids, !!opts.keepalive).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(ids: string[], keepalive: boolean): Promise<SyncResult | null> {
    const items: { local: LocalInterview; ops: Awaited<ReturnType<LocalStore['pending']>> }[] = [];
    for (const id of ids) {
      // The outbox first, then the interview: a change written between the two reads then
      // shows as a newer seq than the last op read, so the snapshot (which is that change's)
      // is held back and the change stays pending for the next send. Read the other way
      // round, its ops would go without any snapshot and the server keep an older state.
      const ops = await this.store.pending(id, this.batch);
      const local = await this.store.get(id);
      if (!local || (local.seq <= local.acked && !local.start)) continue;
      items.push({ local, ops });
    }
    if (!items.length) return null;
    try {
      const res = await this.send(
        {
          deviceId: this.deviceId,
          interviews: items.map(({ local, ops }) => {
            // The snapshot matches the last change: send it only with the whole outbox.
            const all = ops.length && ops[ops.length - 1]!.seq === local.seq;
            return {
              id: local.id,
              ...(local.start ? { start: local.start } : {}),
              ops,
              ...(all
                ? {
                    state: local.state,
                    // What the snapshot builds on: one built on an older state is refused.
                    ...(local.base !== undefined ? { baseVersion: local.base } : {}),
                    position: local.position,
                    activeMs: Math.round(local.activeMs),
                    totalMs: Math.round(local.totalMs),
                  }
                : {}),
            };
          }),
        },
        keepalive,
      );
      for (const [id, upto] of Object.entries(res.acks)) {
        await this.store.acknowledge(id, upto, res.versions?.[id]);
        // The server has created it: the start need not be sent again.
        const local = items.find((x) => x.local.id === id)?.local;
        if (local?.start) await this.store.patch(id, { start: undefined });
      }
      for (const id of ids) this.problems.delete(id);
      for (const [id, code] of Object.entries(res.errors)) this.problems.set(id, code);
      this.failures = 0;
      this.nextTry = 0;
      return res;
    } catch (e) {
      noteIfRevoked(e);
      this.failures++;
      // Twice as long each time, at least what a busy server asked for, a little uneven so
      // devices that failed together do not all come back at once.
      const backoff = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (this.failures - 1));
      const asked = e instanceof ApiError && e.retryAfter ? e.retryAfter * 1000 : 0;
      this.nextTry =
        this.now() + Math.round(Math.max(backoff, asked) * (0.8 + Math.random() * 0.4));
      throw e;
    }
  }
}
