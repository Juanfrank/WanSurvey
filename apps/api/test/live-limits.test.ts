import { HttpException, type MessageEvent } from '@nestjs/common';
import type { Subscription } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetConfigCache } from '../src/config.js';
import type { LiveRepo } from '../src/dashboard/live-repo.js';
import { LiveService, STREAM_JITTER_MS, STREAM_MAX_MS } from '../src/dashboard/live.service.js';
import type { Bus } from '../src/jobs/bus.js';

/** No database: snapshots never arrive, which these tests do not need. */
const repo = { inTenant: () => new Promise(() => undefined) } as unknown as LiveRepo;
const bus: Bus = { publish: () => undefined, subscribe: () => () => undefined } as unknown as Bus;

type Opened = { sub: Subscription; ended: () => boolean };
type Refused = { status: number; body: unknown };

/** The stream, subscribed to; or the 429 a refused one throws. */
function open(live: LiveService, user: string, seen: MessageEvent[] = []): Opened | Refused {
  try {
    let done = false;
    const sub: Subscription = live
      .stream('t1', 'p1', false, user)
      .subscribe({ next: (e) => seen.push(e), complete: () => (done = true) });
    return { sub, ended: () => done };
  } catch (e) {
    expect(e).toBeInstanceOf(HttpException);
    const ex = e as HttpException;
    return { status: ex.getStatus(), body: ex.getResponse() };
  }
}

describe('live dashboard streams (L15)', () => {
  beforeEach(() => {
    process.env.LIVE_STREAMS_PER_USER = '2';
    process.env.LIVE_STREAMS_MAX = '3';
    resetConfigCache();
  });
  afterEach(() => {
    vi.useRealTimers();
    delete process.env.LIVE_STREAMS_PER_USER;
    delete process.env.LIVE_STREAMS_MAX;
    resetConfigCache();
  });

  it('refuses past the streams per person and per process, and frees a place on close', () => {
    const live = new LiveService(repo, bus);
    const a1 = open(live, 'ana');
    const a2 = open(live, 'ana');
    expect('sub' in a1 && 'sub' in a2).toBe(true);
    expect(open(live, 'ana')).toEqual({
      status: 429,
      body: { code: 'TOO_MANY_STREAMS', message: expect.any(String) },
    });
    // Someone else still has room, up to the process's limit.
    const b1 = open(live, 'ben');
    expect('sub' in b1).toBe(true);
    expect(open(live, 'ben')).toMatchObject({ status: 429 });
    // A closed stream gives its place back, to its owner and to the process.
    if ('sub' in a1) a1.sub.unsubscribe();
    expect('sub' in open(live, 'ben')).toBe(true);
    expect(open(live, 'ana')).toMatchObject({ status: 429 });
    live.beforeApplicationShutdown();
    // All ended: everyone has room again.
    expect('sub' in open(live, 'ana')).toBe(true);
    live.beforeApplicationShutdown();
  });

  it('ends each stream within its last 5 of 30 minutes, which gives its place back', () => {
    vi.useFakeTimers();
    process.env.LIVE_STREAMS_PER_USER = '1';
    resetConfigCache();
    const live = new LiveService(repo, bus);
    const seen: MessageEvent[] = [];
    const s = open(live, 'ana', seen);
    if (!('sub' in s)) throw new Error('refused');
    vi.advanceTimersByTime(STREAM_MAX_MS - STREAM_JITTER_MS - 1);
    expect(s.ended()).toBe(false);
    // Heartbeats kept it alive until then.
    expect(seen.filter((e) => e.type === 'heartbeat').length).toBeGreaterThan(90);
    vi.advanceTimersByTime(STREAM_JITTER_MS + 1);
    expect(s.ended()).toBe(true);
    // No timer left behind by the ended stream, and its owner may open another.
    expect(vi.getTimerCount()).toBe(0);
    expect('sub' in open(live, 'ana')).toBe(true);
    live.beforeApplicationShutdown();
  });

  it('takes the place when the stream is granted, and gives it back if it is never opened', () => {
    vi.useFakeTimers();
    const live = new LiveService(repo, bus);
    // Requests arriving together: granted, not yet subscribed to.
    live.stream('t1', 'p1', false, 'ana');
    live.stream('t1', 'p1', false, 'ana');
    expect(open(live, 'ana')).toMatchObject({ status: 429 });
    vi.advanceTimersByTime(30_000);
    expect('sub' in open(live, 'ana')).toBe(true);
    live.beforeApplicationShutdown();
  });
});
